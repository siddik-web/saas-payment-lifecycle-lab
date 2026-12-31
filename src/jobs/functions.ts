import { and, eq, isNull, isNotNull, lt, or } from "drizzle-orm";
import { inngest } from "./client";
import { db } from "../db";
import { authSessions, loginTokens, purchases, rateLimitBuckets } from "../db/schema";
import { createRecoveryToken, hashRecoveryToken, shouldSendRecoveryEmail } from "../lib/recovery";
import { getStripe } from "../lib/stripe";
import { abandonedCheckoutEmailHtml, adminPurchaseEmailHtml, purchaseEmailHtml, refundEmailHtml, sendEmail } from "../lib/email";
import { getRefundStatus, mergeRefundedAmount, shouldRevokeAccess } from "../lib/refunds";
import { dispatchPendingWebhookOutbox } from "../lib/webhook-outbox";
import { markCheckoutAbandoned } from "../lib/purchase-state";
import { runIdempotentSideEffect } from "../lib/side-effects";
import { reconcileStripePayments } from "../lib/reconciliation";
import { logger } from "../lib/logger";

export const completePurchase = inngest.createFunction(
  { id: "complete-purchase", retries: 5 },
  { event: "payment/checkout.completed" },
  async ({ event, step }) => {
    const sessionId = event.data.sessionId as string;

    const session = await step.run("retrieve-and-verify-session", async () => {
      const value = await getStripe().checkout.sessions.retrieve(sessionId);
      if (value.payment_status !== "paid") throw new Error("Stripe session is not paid");
      return {
        id: value.id,
        email: value.customer_details?.email ?? value.customer_email,
        customerId: typeof value.customer === "string" ? value.customer : value.customer?.id ?? null,
        paymentIntentId: typeof value.payment_intent === "string" ? value.payment_intent : value.payment_intent?.id ?? null,
        amount: value.amount_total ?? 0,
        currency: value.currency ?? "usd",
      };
    });

    await step.run("mark-purchase-completed", async () => {
      const [updated] = await db.update(purchases).set({
        status: "completed",
        stripeCustomerId: session.customerId,
        stripePaymentIntentId: session.paymentIntentId,
        amount: session.amount,
        currency: session.currency,
        accessGranted: true,
        purchasedAt: new Date(),
        updatedAt: new Date(),
      }).where(eq(purchases.stripeCheckoutSessionId, session.id)).returning({ id: purchases.id });

      if (!updated) {
        throw new Error("No purchase is linked to Stripe session " + session.id);
      }
    });

    if (session.email) {
      await step.run("send-customer-confirmation", async () => {
        await runIdempotentSideEffect(
          db,
          "purchase-confirmation:" + session.id,
          "purchase_confirmation_email",
          () => sendEmail({
            to: session.email!,
            subject: "Your Payment Lab purchase is confirmed",
            html: purchaseEmailHtml(session.email!, session.amount, session.currency),
          }),
        );
      });
    }

    const adminEmail = process.env.ADMIN_EMAIL;
    if (adminEmail) {
      await step.run("send-admin-notification", async () => {
        await runIdempotentSideEffect(
          db,
          "admin-purchase-notification:" + session.id,
          "admin_purchase_notification",
          () => sendEmail({
            to: adminEmail,
            subject: "New Payment Lab purchase",
            html: adminPurchaseEmailHtml(session.email ?? "Unavailable", session.amount, session.currency, session.id),
          }),
        );
      });
    }

    return { success: true, sessionId };
  },
);

export const processRefund = inngest.createFunction(
  { id: "process-refund", retries: 5 },
  { event: "stripe/refund.updated" },
  async ({ event, step }) => {
    const { paymentIntentId, amountRefunded, originalAmount } = event.data as {
      paymentIntentId: string; amountRefunded: number; originalAmount: number;
    };
    const updatedPurchase = await step.run("update-refund-state", async () => {
      return db.transaction(async (tx) => {
        const [current] = await tx.select().from(purchases)
          .where(eq(purchases.stripePaymentIntentId, paymentIntentId)).for("update");
        if (!current) return null;

        const effectiveAmount = mergeRefundedAmount(current.amountRefunded, amountRefunded, current.amount);
        const effectiveStatus = getRefundStatus(effectiveAmount, current.amount);
        const fullRefund = shouldRevokeAccess(effectiveStatus);
        const [updated] = await tx.update(purchases).set({
          status: effectiveStatus,
          amountRefunded: effectiveAmount,
          accessGranted: fullRefund ? false : current.accessGranted,
          updatedAt: new Date(),
        }).where(eq(purchases.id, current.id))
          .returning({ email: purchases.email, currency: purchases.currency, amountRefunded: purchases.amountRefunded });
        return updated ?? null;
      });
    });

    if (updatedPurchase) {
      const fullRefund = updatedPurchase.amountRefunded === originalAmount;
      await step.run("send-refund-notification", async () => {
        await runIdempotentSideEffect(
          db,
          "refund-notification:" + paymentIntentId + ":" + updatedPurchase.amountRefunded,
          "refund_notification",
          () => sendEmail({
            to: updatedPurchase.email,
            subject: fullRefund ? "Your Payment Lab payment was refunded" : "Your Payment Lab refund was updated",
            html: refundEmailHtml(updatedPurchase.amountRefunded, updatedPurchase.currency, fullRefund),
          }),
        );
      });
    }

    return { fullRefund: updatedPurchase?.amountRefunded === originalAmount };
  },
);

export const expireCheckout = inngest.createFunction(
  { id: "expire-checkout", retries: 3 },
  { event: "stripe/checkout.expired" },
  async ({ event, step }) => {
    const sessionId = event.data.sessionId as string;
    await step.run("mark-checkout-abandoned", async () => {
      await markCheckoutAbandoned(db, sessionId);
    });

    const recovery = await step.run("prepare-opt-in-recovery-email", async () => {
      const purchase = await db.query.purchases.findFirst({
        where: eq(purchases.stripeCheckoutSessionId, sessionId),
      });
      if (!purchase || !shouldSendRecoveryEmail(purchase.recoveryConsent, purchase.status)) {
        return null;
      }

      const secret = process.env.RECOVERY_TOKEN_SECRET ?? "";
      if (secret.length < 32) {
        throw new Error("RECOVERY_TOKEN_SECRET must contain at least 32 characters to send recovery emails");
      }

      // Reconstruct an existing token deterministically after retries; never rotate a live link.
      if (purchase.recoveryTokenHash && purchase.recoveryTokenExpiresAt &&
          purchase.recoveryTokenExpiresAt.getTime() > Date.now()) {
        const expiresAtSeconds = Math.floor(purchase.recoveryTokenExpiresAt.getTime() / 1000);
        const existing = createRecoveryToken(purchase.id, secret, Math.floor(Date.now() / 1000), expiresAtSeconds);
        if (hashRecoveryToken(existing.token) === purchase.recoveryTokenHash) {
          return { email: purchase.email, url: `${process.env.APP_URL ?? "http://localhost:3000"}/recover?token=${encodeURIComponent(existing.token)}` };
        }
        throw new Error("Stored recovery token does not match the signed token");
      }

      const created = createRecoveryToken(purchase.id, secret);
      const [stored] = await db.update(purchases).set({
        recoveryTokenHash: hashRecoveryToken(created.token),
        recoveryTokenExpiresAt: created.expiresAt,
        updatedAt: new Date(),
      }).where(and(
        eq(purchases.id, purchase.id),
        eq(purchases.status, "abandoned"),
        eq(purchases.recoveryConsent, true),
        isNull(purchases.recoveryTokenHash),
      )).returning({ id: purchases.id });

      if (!stored) {
        const latest = await db.query.purchases.findFirst({ where: eq(purchases.id, purchase.id) });
        if (!latest?.recoveryTokenHash || !latest.recoveryTokenExpiresAt ||
            latest.recoveryTokenExpiresAt.getTime() <= Date.now()) return null;
        const existing = createRecoveryToken(
          latest.id,
          secret,
          Math.floor(Date.now() / 1000),
          Math.floor(latest.recoveryTokenExpiresAt.getTime() / 1000),
        );
        if (hashRecoveryToken(existing.token) !== latest.recoveryTokenHash) {
          throw new Error("Stored recovery token does not match the signed token");
        }
        return { email: latest.email, url: `${process.env.APP_URL ?? "http://localhost:3000"}/recover?token=${encodeURIComponent(existing.token)}` };
      }

      return {
        email: purchase.email,
        url: `${process.env.APP_URL ?? "http://localhost:3000"}/recover?token=${encodeURIComponent(created.token)}`,
      };
    });

    if (recovery) {
      await step.run("send-opt-in-recovery-email", async () => {
        await runIdempotentSideEffect(
          db,
          "abandoned-checkout-recovery:" + sessionId,
          "abandoned_checkout_recovery_email",
          () => sendEmail({
            to: recovery.email,
            subject: "Your checkout link is ready",
            html: abandonedCheckoutEmailHtml(recovery.url),
          }),
        );
      });
    }

    return { sessionId, recoveryEmailSent: Boolean(recovery) };
  },
);

// A scheduled safety net for webhook deliveries that were persisted but could not
// be sent to Inngest. Each row is atomically claimed with a recoverable lease.
export const dispatchPendingWebhookOutboxJob = inngest.createFunction(
  { id: "dispatch-pending-webhook-outbox", retries: 2, concurrency: { limit: 1 } },
  { cron: "* * * * *" },
  async ({ step }) => {
    return step.run("dispatch-pending-outbox-batch", async () => {
      return dispatchPendingWebhookOutbox(
        db,
        (queuedEvent) => inngest.send(queuedEvent),
        50,
      );
    });
  },
);


export const reconcileStripePaymentsJob = inngest.createFunction(
  { id: "reconcile-stripe-payments", retries: 2, concurrency: { limit: 1 } },
  { cron: "*/15 * * * *" },
  async ({ step }) => step.run("reconcile-recent-stripe-payments", async () => {
    return reconcileStripePayments(
      db,
      getStripe(),
      (event) => inngest.send(event),
    );
  }),
);


// Daily cleanup for one-time login tokens and revocable customer sessions.
// This is safe to run on every deployment because deletes are idempotent.
export const cleanupExpiredAuthRecordsJob = inngest.createFunction(
  { id: "cleanup-expired-auth-records", retries: 2, concurrency: { limit: 1 } },
  { cron: "17 3 * * *" },
  async ({ step }) => step.run("delete-expired-auth-records", async () => {
    const now = new Date();
    const deletedLoginTokens = await db.delete(loginTokens)
      .where(or(lt(loginTokens.expiresAt, now), isNotNull(loginTokens.consumedAt)))
      .returning({ id: loginTokens.id });
    const deletedSessions = await db.delete(authSessions)
      .where(or(lt(authSessions.expiresAt, now), isNotNull(authSessions.revokedAt)))
      .returning({ id: authSessions.id });
    const deletedRateLimitBuckets = await db.delete(rateLimitBuckets)
      .where(lt(rateLimitBuckets.resetAt, now))
      .returning({ key: rateLimitBuckets.key });

    const result = {
      loginTokensDeleted: deletedLoginTokens.length,
      sessionsDeleted: deletedSessions.length,
      rateLimitBucketsDeleted: deletedRateLimitBuckets.length,
    };
    logger.info("expired_auth_records_cleaned", result);
    return result;
  }),
);
