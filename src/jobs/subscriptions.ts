import { inngest } from "./client";
import { db } from "../db";
import { getStripe } from "../lib/stripe";
import { syncStripeSubscription } from "../lib/subscriptions";
import { logger } from "../lib/logger";

export const syncSubscription = inngest.createFunction(
  { id: "sync-stripe-subscription", retries: 5 },
  { event: "stripe/subscription.sync" },
  async ({ event, step }) => {
    const subscriptionId = event.data.subscriptionId as string;
    try {
      return await step.run("retrieve-and-sync-subscription", () =>
        syncStripeSubscription(db, getStripe(), subscriptionId),
      );
    } catch (error) {
      logger.error("stripe_subscription_sync_failed", {
        subscriptionId,
        error: error instanceof Error ? error.message : "Unknown error",
      });
      throw error;
    }
  },
);
