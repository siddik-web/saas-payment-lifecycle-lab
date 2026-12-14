import "dotenv/config";
import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { logger } from "./lib/logger";
import { incrementMetric, metricsSnapshot } from "./lib/metrics";
import { rateLimit } from "./lib/rate-limit";
import { serve } from "@hono/node-server";
import { serve as serveInngest } from "inngest/hono";
import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import { purchases, refundAudits, users } from "./db/schema";
import { getStripe, verifyStripeEvent } from "./lib/stripe";
import { validateRefundRequest } from "./lib/refunds";
import { hashRecoveryToken, verifyRecoveryToken } from "./lib/recovery";
import { routeStripeEvent } from "./lib/webhook-routing";
import { dispatchWebhookOutboxEntry, persistVerifiedStripeEvent } from "./lib/webhook-outbox";
import { inngest } from "./jobs/client";
import { completePurchase, dispatchPendingWebhookOutboxJob, expireCheckout, processRefund, reconcileStripePaymentsJob } from "./jobs/functions";

const app = new Hono();
const port = Number(process.env.PORT ?? 3000);
const appUrl = process.env.APP_URL ?? `http://localhost:${port}`;
const functions = [completePurchase, expireCheckout, processRefund, dispatchPendingWebhookOutboxJob, reconcileStripePaymentsJob];

app.use("*", async (c, next) => {
  const supplied = c.req.header("x-request-id") ?? "";
  const requestId = /^[a-zA-Z0-9._-]{1,128}$/.test(supplied) ? supplied : crypto.randomUUID();
  const started = Date.now();
  c.header("X-Request-ID", requestId);
  try {
    await next();
    incrementMetric("http_requests_total");
    incrementMetric("http_status_" + c.res.status);
    logger.info("http_request_completed", {
      requestId,
      method: c.req.method,
      path: new URL(c.req.url).pathname,
      status: c.res.status,
      durationMs: Date.now() - started,
    });
  } catch (error) {
    incrementMetric("http_requests_total");
    incrementMetric("http_errors_total");
    logger.error("http_request_failed", {
      requestId,
      method: c.req.method,
      path: new URL(c.req.url).pathname,
      durationMs: Date.now() - started,
      error: error instanceof Error ? error.message : "Unknown error",
    });
    throw error;
  }
});

app.onError((error, c) => {
  logger.error("unhandled_http_error", {
    requestId: c.res.headers.get("X-Request-ID"),
    error: error.message,
  });
  return c.json({ error: "Internal server error", requestId: c.res.headers.get("X-Request-ID") }, 500);
});

app.get("/health/live", (c) => c.json({ ok: true, service: "saas-payment-lifecycle-lab" }));
app.get("/health", (c) => c.json({ ok: true, service: "saas-payment-lifecycle-lab" }));
app.get("/health/ready", async (c) => {
  try {
    await db.execute({ sql: "select 1", params: [] } as never);
    return c.json({ ok: true, checks: { database: "ok" } });
  } catch {
    return c.json({ ok: false, checks: { database: "failed" } }, 503);
  }
});
app.get("/metrics", async (c) => {
  const configuredToken = process.env.ADMIN_API_TOKEN ?? "";
  const authorization = c.req.header("authorization") ?? "";
  const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  const expectedBytes = Buffer.from(configuredToken);
  const suppliedBytes = Buffer.from(supplied);
  if (!configuredToken || expectedBytes.length !== suppliedBytes.length || !timingSafeEqual(expectedBytes, suppliedBytes)) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  return c.json(metricsSnapshot());
});

app.use("/api/checkout", rateLimit({ prefix: "checkout", limit: 10, windowMs: 60_000 }));
app.use("/api/admin/refunds", rateLimit({ prefix: "admin-refunds", limit: 10, windowMs: 60_000 }));
app.use("/recover", rateLimit({ prefix: "recovery", limit: 20, windowMs: 60_000 }));

app.get("/", (c) => c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment Lifecycle Lab</title><style>body{font:16px system-ui;max-width:680px;margin:8vh auto;padding:24px;color:#172033}main{border:1px solid #dbe2ea;border-radius:18px;padding:32px}input,button{font:inherit;padding:12px;border-radius:8px}input{border:1px solid #cbd5e1;width:100%;box-sizing:border-box;margin:8px 0 16px}button{background:#172033;color:white;border:0;cursor:pointer;width:100%}.muted{color:#64748b}</style></head><body><main><p class="muted">HANDS-ON PRACTICE PROJECT</p><h1>SaaS Payment Lifecycle Lab</h1><p>Test a one-time Pro purchase using Stripe Checkout.</p><form id="checkout"><label>Email address</label><input name="email" type="email" required placeholder="you@example.com"><label style="display:flex;gap:8px;align-items:flex-start;margin:8px 0 16px"><input name="recoveryConsent" type="checkbox" value="true" style="width:auto;margin:3px 0 0"><span>Yes, email me one reminder if I leave checkout unfinished. I can ignore it; this is optional.</span></label><button>Continue to secure checkout</button></form><p class="muted" id="status">Stripe test mode only. No real charge.</p></main><script>document.querySelector('#checkout').addEventListener('submit',async e=>{e.preventDefault();const status=document.querySelector('#status');status.textContent='Creating checkout…';try{const r=await fetch('/api/checkout',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:new FormData(e.target).get('email'),recoveryConsent:new FormData(e.target).get('recoveryConsent')==='true'})});const data=await r.json();if(!r.ok)throw new Error(data.error||'Checkout failed');location.href=data.url}catch(err){status.textContent=err.message}})</script></body></html>`));

app.post("/api/checkout", async (c) => {
  const parsed = z.object({ email: z.string().email().max(255), recoveryConsent: z.boolean().optional().default(false) }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "A valid email address is required" }, 400);

  const priceId = process.env.STRIPE_PRICE_ID;
  if (!priceId) return c.json({ error: "STRIPE_PRICE_ID is not configured. Run bun run seed." }, 503);

  const email = parsed.data.email.toLowerCase();
  const userId = crypto.randomUUID();
  const purchaseId = crypto.randomUUID();

  await db.insert(users).values({ id: userId, email }).onConflictDoNothing();
  const existingUser = await db.query.users.findFirst({ where: eq(users.email, email) });
  if (!existingUser) return c.json({ error: "Unable to create customer record" }, 500);

  const purchase = await db.insert(purchases).values({
    id: purchaseId,
    userId: existingUser.id,
    email,
    recoveryConsent: parsed.data.recoveryConsent,
    stripePriceId: priceId,
    status: "pending",
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  }).returning({ id: purchases.id });

  try {
    const session = await getStripe().checkout.sessions.create({
      mode: "payment",
      line_items: [{ price: priceId, quantity: 1 }],
      customer_email: email,
      success_url: `${appUrl}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${appUrl}/?checkout=cancelled`,
      metadata: { purchaseId: purchase[0]!.id, userId: existingUser.id },
      allow_promotion_codes: true,
    }, { idempotencyKey: `checkout-${purchaseId}` });

    await db.update(purchases).set({
      stripeCheckoutSessionId: session.id,
      updatedAt: new Date(),
    }).where(eq(purchases.id, purchaseId));

    return c.json({ url: session.url });
  } catch (error) {
    await db.delete(purchases).where(eq(purchases.id, purchaseId));
    logger.error("checkout_creation_failed", { error: error instanceof Error ? error.message : "Unknown error" });
    return c.json({ error: "Could not create checkout session" }, 502);
  }
});


app.get("/recover", async (c) => {
  const token = c.req.query("token") ?? "";
  const secret = process.env.RECOVERY_TOKEN_SECRET ?? "";
  const verified = verifyRecoveryToken(token, secret);
  if (!verified) return c.text("This checkout recovery link is invalid or has expired.", 410);

  const tokenHash = hashRecoveryToken(token);
  const purchase = await db.query.purchases.findFirst({
    where: and(
      eq(purchases.id, verified.purchaseId),
      eq(purchases.status, "abandoned"),
      eq(purchases.recoveryConsent, true),
      eq(purchases.recoveryTokenHash, tokenHash),
      gt(purchases.recoveryTokenExpiresAt, new Date()),
    ),
  });
  if (!purchase) return c.text("This checkout recovery link has already been used or is no longer available.", 410);

  try {
    // A new Checkout Session is created; the expired Stripe Session is never reused.
    const session = await getStripe().checkout.sessions.create({
      mode: "payment",
      line_items: [{ price: purchase.stripePriceId, quantity: 1 }],
      customer_email: purchase.email,
      success_url: `${appUrl}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${appUrl}/?checkout=cancelled`,
      metadata: { purchaseId: purchase.id, userId: purchase.userId, recovery: "true" },
      allow_promotion_codes: true,
    }, { idempotencyKey: `recovery-${tokenHash}` });

    const [claimed] = await db.update(purchases).set({
      status: "pending",
      stripeCheckoutSessionId: session.id,
      recoveryTokenHash: null,
      recoveryTokenExpiresAt: null,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      updatedAt: new Date(),
    }).where(and(
      eq(purchases.id, purchase.id),
      eq(purchases.status, "abandoned"),
      eq(purchases.recoveryTokenHash, tokenHash),
      gt(purchases.recoveryTokenExpiresAt, new Date()),
    )).returning({ id: purchases.id });

    if (!claimed) return c.text("This checkout recovery link has already been used.", 410);
    return c.redirect(session.url!, 303);
  } catch (error) {
    logger.error("checkout_recovery_failed", { error: error instanceof Error ? error.message : "Unknown error" });
    return c.text("We could not restart checkout. Please contact support.", 502);
  }
});

app.get("/success", (c) => c.html(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment status</title><body style="font:16px system-ui;max-width:620px;margin:10vh auto;padding:24px"><h1>Thanks for checking out!</h1><p>Your payment is being verified by the server. This page alone does not confirm payment or grant access.</p><p>Refresh your purchase status through the authenticated account flow in a future exercise.</p><a href="/">Back to demo</a></body></html>`));


app.post("/api/admin/refunds", async (c) => {
  const configuredToken = process.env.ADMIN_API_TOKEN;
  const authorization = c.req.header("authorization") ?? "";
  const suppliedToken = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!configuredToken || !suppliedToken) return c.json({ error: "Unauthorized" }, 401);
  const expected = Buffer.from(configuredToken);
  const supplied = Buffer.from(suppliedToken);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const idempotencyKey = c.req.header("idempotency-key");
  if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 255) {
    return c.json({ error: "A unique Idempotency-Key header (8–255 characters) is required" }, 400);
  }
  const parsed = z.object({
    purchaseId: z.string().min(1).max(128),
    amount: z.number().int().positive().optional(),
    reason: z.string().trim().max(500).optional(),
  }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid refund request" }, 400);

  let reservation: { auditId: string; paymentIntentId: string; amount: number; currency: string } | null = null;
  try {
    const result = await db.transaction(async (tx) => {
      const existing = await tx.query.refundAudits.findFirst({
        where: eq(refundAudits.idempotencyKey, idempotencyKey),
      });
      if (existing) {
        if (existing.purchaseId !== parsed.data.purchaseId) return { kind: "conflict" as const };
        return { kind: "existing" as const, audit: existing };
      }

      const [purchase] = await tx.select().from(purchases)
        .where(eq(purchases.id, parsed.data.purchaseId)).for("update");
      if (!purchase || !purchase.stripePaymentIntentId || purchase.amount <= 0 ||
          !["completed", "partially_refunded"].includes(purchase.status)) {
        return { kind: "not_refundable" as const };
      }

      const audits = await tx.select().from(refundAudits)
        .where(eq(refundAudits.purchaseId, purchase.id));
      const reserved = audits
        .filter((audit) => audit.status === "pending" || audit.status === "succeeded")
        .reduce((total, audit) => total + audit.amount, 0);
      const remaining = purchase.amount - Math.max(purchase.amountRefunded, reserved);
      const amount = parsed.data.amount ?? remaining;
      try {
        validateRefundRequest(amount, remaining);
      } catch {
        return { kind: "invalid_amount" as const, remaining };
      }

      const auditId = crypto.randomUUID();
      await tx.insert(refundAudits).values({
        id: auditId,
        purchaseId: purchase.id,
        idempotencyKey,
        amount,
        currency: purchase.currency,
        actor: "admin",
        reason: parsed.data.reason ?? null,
        status: "pending",
      });
      return {
        kind: "reserved" as const,
        auditId,
        paymentIntentId: purchase.stripePaymentIntentId,
        amount,
        currency: purchase.currency,
      };
    });

    if (result.kind === "conflict") return c.json({ error: "Idempotency key was already used for another purchase" }, 409);
    if (result.kind === "not_refundable") return c.json({ error: "Purchase is not refundable" }, 404);
    if (result.kind === "invalid_amount") return c.json({ error: "Refund exceeds the remaining refundable balance", remaining: result.remaining }, 409);
    if (result.kind === "existing") {
      if (result.audit.status === "succeeded") {
        return c.json({ refundId: result.audit.stripeRefundId, status: "succeeded", replayed: true });
      }
      return c.json({ error: "A refund request with this idempotency key already exists", status: result.audit.status }, 409);
    }

    reservation = result;
    try {
      const refund = await getStripe().refunds.create({
        payment_intent: reservation.paymentIntentId,
        amount: reservation.amount,
        metadata: {
          purchaseId: parsed.data.purchaseId,
          auditId: reservation.auditId,
          ...(parsed.data.reason ? { reason: parsed.data.reason } : {}),
        },
      }, { idempotencyKey: `admin-refund-${idempotencyKey}` });

      const auditStatus = refund.status === "succeeded"
        ? "succeeded"
        : refund.status === "failed" || refund.status === "canceled" ? "failed" : "pending";
      await db.update(refundAudits).set({
        stripeRefundId: refund.id,
        status: auditStatus,
        lastError: auditStatus === "failed" ? `Stripe refund status: ${refund.status}` : null,
        updatedAt: new Date(),
      }).where(eq(refundAudits.id, reservation.auditId));

      return c.json({ refundId: refund.id, amount: reservation.amount, currency: reservation.currency, status: refund.status });
    } catch (error) {
      await db.update(refundAudits).set({
        status: "failed",
        lastError: error instanceof Error ? error.message.slice(0, 1000) : "Unknown Stripe error",
        updatedAt: new Date(),
      }).where(eq(refundAudits.id, reservation.auditId));
      logger.error("admin_refund_request_failed", { error: error instanceof Error ? error.message : "Unknown error" });
      return c.json({ error: "Stripe refund request failed; inspect the audit record before retrying" }, 502);
    }
  } catch (error) {
    logger.error("admin_refund_reservation_failed", { error: error instanceof Error ? error.message : "Unknown error" });
    return c.json({ error: "Could not reserve refund request" }, 500);
  }
});

app.post("/api/webhooks/stripe", async (c) => {
  const signature = c.req.header("stripe-signature");
  if (!signature) return c.json({ error: "Missing Stripe signature" }, 400);

  let event;
  try {
    const rawBody = await c.req.text();
    event = await verifyStripeEvent(rawBody, signature);
  } catch (error) {
    logger.warn("stripe_webhook_signature_verification_failed", { error: error instanceof Error ? error.message : "Unknown error" });
    return c.json({ error: "Invalid webhook signature" }, 400);
  }

  const routed = routeStripeEvent(event);
  const outboxEntry = await persistVerifiedStripeEvent(db, event, routed);

  if (!outboxEntry || outboxEntry.status === "dispatched") {
    return c.json({ received: true, duplicate: true });
  }

  const dispatch = await dispatchWebhookOutboxEntry(
    db,
    outboxEntry.id,
    (queuedEvent) => inngest.send(queuedEvent),
  );

  if (!dispatch.claimed) {
    // Another request or the scheduled worker owns the active dispatch lease.
    return c.json({ received: true, duplicate: true });
  }

  if (!dispatch.dispatched) {
    logger.error("webhook_outbox_dispatch_failed", { error: dispatch.error });
    return c.json({ error: "Webhook queued for retry" }, 500);
  }

  return c.json({ received: true });
});

app.on(["GET", "POST", "PUT"], "/api/inngest", (c) => {
  const handler = serveInngest({ client: inngest, functions });
  return handler(c);
});

app.get("/api/purchases/:id", async (c) => {
  const purchase = await db.query.purchases.findFirst({
    where: and(eq(purchases.id, c.req.param("id")), eq(purchases.status, "completed")),
  });
  if (!purchase) return c.json({ error: "Purchase not found" }, 404);
  return c.json({ id: purchase.id, status: purchase.status, accessGranted: purchase.accessGranted });
});

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Payment Lifecycle Lab running at ${info.address}:${info.port}`);
});
