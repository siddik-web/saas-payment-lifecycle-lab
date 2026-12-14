import { eq } from "drizzle-orm";
import { inngest } from "./client";
import { db } from "../db";
import { purchases } from "../db/schema";
import { getStripe } from "../lib/stripe";
import { purchaseEmailHtml, sendEmail } from "../lib/email";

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
      await db.update(purchases).set({
        status: "completed",
        stripeCustomerId: session.customerId,
        stripePaymentIntentId: session.paymentIntentId,
        amount: session.amount,
        currency: session.currency,
        accessGranted: true,
        purchasedAt: new Date(),
        updatedAt: new Date(),
      }).where(eq(purchases.stripeCheckoutSessionId, session.id));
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
    const fullRefund = amountRefunded >= originalAmount;

    await step.run("update-refund-state", async () => {
      await db.update(purchases).set({
        status: fullRefund ? "refunded" : "partially_refunded",
        amountRefunded,
        accessGranted: fullRefund ? false : true,
        updatedAt: new Date(),
      }).where(eq(purchases.stripePaymentIntentId, paymentIntentId));
    });

    return { fullRefund };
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
