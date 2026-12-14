import { eq } from "drizzle-orm";
import { inngest } from "./client";
import { db } from "../db";
import { purchases } from "../db/schema";
import { getStripe } from "../lib/stripe";
import { adminPurchaseEmailHtml, purchaseEmailHtml, refundEmailHtml, sendEmail } from "../lib/email";
import { getRefundStatus, shouldRevokeAccess } from "../lib/refunds";
import { dispatchPendingWebhookOutbox } from "../lib/webhook-outbox";
import { markCheckoutAbandoned } from "../lib/purchase-state";
import { runIdempotentSideEffect } from "../lib/side-effects";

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
    const refundStatus = getRefundStatus(amountRefunded, originalAmount);
    const revokeAccess = shouldRevokeAccess(refundStatus);

    await step.run("update-refund-state", async () => {
      const [purchase] = await db.update(purchases).set({
        status: refundStatus,
        amountRefunded,
        accessGranted: !revokeAccess,
        updatedAt: new Date(),
      }).where(eq(purchases.stripePaymentIntentId, paymentIntentId))
        .returning({ email: purchases.email, currency: purchases.currency });
      if (!purchase) return;

      await runIdempotentSideEffect(
        db,
        "refund-notification:" + paymentIntentId + ":" + amountRefunded,
        "refund_notification",
        () => sendEmail({
          to: purchase.email,
          subject: revokeAccess ? "Your Payment Lab payment was refunded" : "Your Payment Lab refund was updated",
          html: refundEmailHtml(amountRefunded, purchase.currency, revokeAccess),
        }),
      );
    });

    return { fullRefund: revokeAccess };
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
    return { sessionId, recoveryEmail: "TODO: implement opt-in recovery email" };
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
