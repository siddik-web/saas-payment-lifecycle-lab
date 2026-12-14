import type Stripe from "stripe";
import { eq } from "drizzle-orm";
import type { db } from "../db";
import { subscriptions } from "../db/schema";

type Database = typeof db;

export async function syncStripeSubscription(database: Database, stripe: Stripe, subscriptionId: string) {
  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  const userId = subscription.metadata?.userId;
  const customerId = typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;
  const priceId = subscription.items.data[0]?.price.id;
  if (!userId || !priceId) throw new Error("Subscription is missing required userId metadata or price");

  const values = {
    userId,
    stripeSubscriptionId: subscription.id,
    stripeCustomerId: customerId,
    stripePriceId: priceId,
    status: subscription.status,
    currentPeriodEnd: new Date(subscription.current_period_end * 1000),
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    updatedAt: new Date(),
  };
  await database.insert(subscriptions).values({ id: subscription.id, ...values })
    .onConflictDoUpdate({ target: subscriptions.stripeSubscriptionId, set: values });
  return { id: subscription.id, status: subscription.status, userId };
}

export async function findActiveSubscription(database: Database, userId: string) {
  const rows = await database.select().from(subscriptions).where(eq(subscriptions.userId, userId));
  return rows.find((row) => ["active", "trialing", "past_due"].includes(row.status)) ?? null;
}
