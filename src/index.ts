import "dotenv/config";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { serve as serveInngest } from "inngest/hono";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import { purchases, stripeEvents, users, webhookOutbox } from "./db/schema";
import { getStripe, verifyStripeEvent } from "./lib/stripe";
import { routeStripeEvent } from "./lib/webhook-routing";
import { inngest } from "./jobs/client";
import { completePurchase, dispatchPendingWebhookOutbox, expireCheckout, processRefund } from "./jobs/functions";

const app = new Hono();
const port = Number(process.env.PORT ?? 3000);
const appUrl = process.env.APP_URL ?? `http://localhost:${port}`;
const functions = [completePurchase, expireCheckout, processRefund, dispatchPendingWebhookOutbox];

app.get("/health", (c) => c.json({ ok: true, service: "saas-payment-lifecycle-lab" }));

app.get("/", (c) => c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment Lifecycle Lab</title><style>body{font:16px system-ui;max-width:680px;margin:8vh auto;padding:24px;color:#172033}main{border:1px solid #dbe2ea;border-radius:18px;padding:32px}input,button{font:inherit;padding:12px;border-radius:8px}input{border:1px solid #cbd5e1;width:100%;box-sizing:border-box;margin:8px 0 16px}button{background:#172033;color:white;border:0;cursor:pointer;width:100%}.muted{color:#64748b}</style></head><body><main><p class="muted">HANDS-ON PRACTICE PROJECT</p><h1>SaaS Payment Lifecycle Lab</h1><p>Test a one-time Pro purchase using Stripe Checkout.</p><form id="checkout"><label>Email address</label><input name="email" type="email" required placeholder="you@example.com"><button>Continue to secure checkout</button></form><p class="muted" id="status">Stripe test mode only. No real charge.</p></main><script>document.querySelector('#checkout').addEventListener('submit',async e=>{e.preventDefault();const status=document.querySelector('#status');status.textContent='Creating checkout…';try{const r=await fetch('/api/checkout',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:new FormData(e.target).get('email')})});const data=await r.json();if(!r.ok)throw new Error(data.error||'Checkout failed');location.href=data.url}catch(err){status.textContent=err.message}})</script></body></html>`));

app.post("/api/checkout", async (c) => {
  const parsed = z.object({ email: z.string().email().max(255) }).safeParse(await c.req.json().catch(() => null));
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
    console.error("Checkout creation failed", error);
    return c.json({ error: "Could not create checkout session" }, 502);
  }
});

app.get("/success", (c) => c.html(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment status</title><body style="font:16px system-ui;max-width:620px;margin:10vh auto;padding:24px"><h1>Thanks for checking out!</h1><p>Your payment is being verified by the server. This page alone does not confirm payment or grant access.</p><p>Refresh your purchase status through the authenticated account flow in a future exercise.</p><a href="/">Back to demo</a></body></html>`));

app.post("/api/webhooks/stripe", async (c) => {
  const signature = c.req.header("stripe-signature");
  if (!signature) return c.json({ error: "Missing Stripe signature" }, 400);

  let event;
  try {
    const rawBody = await c.req.text();
    event = await verifyStripeEvent(rawBody, signature);
  } catch (error) {
    console.warn("Stripe webhook signature verification failed", error);
    return c.json({ error: "Invalid webhook signature" }, 400);
  }

  const routed = routeStripeEvent(event);
  const outboxEntry = await db.transaction(async (tx) => {
    const [newEvent] = await tx.insert(stripeEvents)
      .values({ id: event.id, type: event.type })
      .onConflictDoNothing()
      .returning({ id: stripeEvents.id });

    if (!newEvent) {
      return tx.query.webhookOutbox.findFirst({
        where: eq(webhookOutbox.stripeEventId, event.id),
      });
    }

    const [created] = await tx.insert(webhookOutbox).values({
      id: crypto.randomUUID(),
      stripeEventId: event.id,
      eventType: event.type,
      payload: routed ? { name: routed.name, data: routed.data } : {},
      status: routed ? "pending" : "dispatched",
      dispatchedAt: routed ? null : new Date(),
    }).returning();

    return created;
  });

  // An event already dispatched is a safe duplicate. Pending entries are retried
  // from the durable outbox when Stripe redelivers after a transient queue failure.
  if (!outboxEntry || outboxEntry.status === "dispatched") {
    return c.json({ received: true, duplicate: true });
  }

  try {
    const payload = outboxEntry.payload as {
      name: "payment/checkout.completed" | "stripe/checkout.expired" | "stripe/refund.updated";
      data: Record<string, string | number>;
    };

    await inngest.send({
      id: outboxEntry.stripeEventId,
      name: payload.name,
      data: payload.data,
    });

    await db.update(webhookOutbox).set({
      status: "dispatched",
      dispatchedAt: new Date(),
      attempts: outboxEntry.attempts + 1,
      lastError: null,
    }).where(eq(webhookOutbox.id, outboxEntry.id));

    return c.json({ received: true });
  } catch (error) {
    await db.update(webhookOutbox).set({
      attempts: outboxEntry.attempts + 1,
      lastError: error instanceof Error ? error.message.slice(0, 1000) : "Unknown queue error",
    }).where(eq(webhookOutbox.id, outboxEntry.id));

    console.error("Webhook outbox dispatch failed", error);
    return c.json({ error: "Webhook queued for retry" }, 500);
  }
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
