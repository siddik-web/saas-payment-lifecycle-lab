import { asc, eq } from "drizzle-orm";
import { inngest } from "./client";
import { db } from "../db";
import { purchases, webhookOutbox } from "../db/schema";
import { getStripe } from "../lib/stripe";
import { purchaseEmailHtml, sendEmail } from "../lib/email";
import { getRefundStatus, shouldRevokeAccess } from "../lib/refunds";

export const completePurchase = inngest.createFunction(
  { id: "complete-purchase", retries: 5, triggers: [{ event: "payment/checkout.completed" }] },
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
        await sendEmail({
          to: session.email!,
          subject: "Your Payment Lab purchase is confirmed",
          html: purchaseEmailHtml(session.email!, session.amount, session.currency),
        });
      });
    }

    const adminEmail = process.env.ADMIN_EMAIL;
    if (adminEmail) {
      await step.run("send-admin-notification", async () => {
        await sendEmail({
          to: adminEmail,
          subject: "New Payment Lab purchase",
          html: `<p>New purchase received: ${session.amount} ${session.currency.toUpperCase()}.</p>`,
        });
      });
    }

    return { success: true, sessionId };
  },
);

export const processRefund = inngest.createFunction(
  { id: "process-refund", retries: 5, triggers: [{ event: "stripe/refund.updated" }] },
  async ({ event, step }) => {
    const { paymentIntentId, amountRefunded, originalAmount } = event.data as {
      paymentIntentId: string; amountRefunded: number; originalAmount: number;
    };
    const refundStatus = getRefundStatus(amountRefunded, originalAmount);
    const revokeAccess = shouldRevokeAccess(refundStatus);

    await step.run("update-refund-state", async () => {
      await db.update(purchases).set({
        status: refundStatus,
        amountRefunded,
        accessGranted: !revokeAccess,
        updatedAt: new Date(),
      }).where(eq(purchases.stripePaymentIntentId, paymentIntentId));
    });

    return { fullRefund: revokeAccess };
  },
);

export const expireCheckout = inngest.createFunction(
  { id: "expire-checkout", retries: 3, triggers: [{ event: "stripe/checkout.expired" }] },
  async ({ event, step }) => {
    const sessionId = event.data.sessionId as string;
    await step.run("mark-checkout-abandoned", async () => {
      await db.update(purchases).set({
        status: "abandoned",
        updatedAt: new Date(),
      }).where(eq(purchases.stripeCheckoutSessionId, sessionId));
    });
    return { sessionId, recoveryEmail: "TODO: implement opt-in recovery email" };
  },
);

// A scheduled safety net for webhook deliveries that were persisted but could not
// be sent to Inngest. Stripe redelivery remains useful, but is no longer required.
export const dispatchPendingWebhookOutbox = inngest.createFunction(
  { id: "dispatch-pending-webhook-outbox", retries: 2, concurrency: { limit: 1 }, triggers: [{ cron: "* * * * *" }] },
  async ({ step }) => {
    return step.run("dispatch-pending-outbox-batch", async () => {
      const pending = await db.select().from(webhookOutbox)
        .where(eq(webhookOutbox.status, "pending"))
        .orderBy(asc(webhookOutbox.createdAt))
        .limit(50);

      let dispatched = 0;
      let failed = 0;

      for (const entry of pending) {
        try {
          const payload = entry.payload as {
            name: "payment/checkout.completed" | "stripe/checkout.expired" | "stripe/refund.updated";
            data: Record<string, string | number>;
          };

          await inngest.send({
            id: entry.stripeEventId,
            name: payload.name,
            data: payload.data,
          });

          await db.update(webhookOutbox).set({
            status: "dispatched",
            dispatchedAt: new Date(),
            attempts: entry.attempts + 1,
            lastError: null,
          }).where(eq(webhookOutbox.id, entry.id));
          dispatched += 1;
        } catch (error) {
          await db.update(webhookOutbox).set({
            attempts: entry.attempts + 1,
            lastError: error instanceof Error ? error.message.slice(0, 1000) : "Unknown queue error",
          }).where(eq(webhookOutbox.id, entry.id));
          failed += 1;
        }
      }

      return { scanned: pending.length, dispatched, failed };
    });
  },
);
