import { and, eq, lt } from "drizzle-orm";
import type Stripe from "stripe";
import type { db } from "../db";
import { purchases } from "../db/schema";
import { logger } from "./logger";

type Database = typeof db;
type EventSender = (event: { id: string; name: "payment/checkout.completed"; data: { sessionId: string; reconciliation: true } }) => Promise<unknown>;

export async function reconcileStripePayments(
  database: Database,
  stripe: Stripe,
  send: EventSender,
  now = new Date(),
) {
  const staleBefore = new Date(now.getTime() - 5 * 60 * 1000);
  const pending = await database.select({
    id: purchases.id,
    sessionId: purchases.stripeCheckoutSessionId,
  }).from(purchases).where(and(
    eq(purchases.status, "pending"),
    lt(purchases.createdAt, staleBefore),
  )).limit(100);

  let inspected = 0;
  let recovered = 0;
  let failures = 0;
  for (const purchase of pending) {
    if (!purchase.sessionId) continue;
    inspected += 1;
    try {
      const session = await stripe.checkout.sessions.retrieve(purchase.sessionId);
      if (session.payment_status !== "paid") continue;
      await send({
        id: "reconcile-" + session.id,
        name: "payment/checkout.completed",
        data: { sessionId: session.id, reconciliation: true },
      });
      recovered += 1;
    } catch (error) {
      failures += 1;
      logger.error("payment_reconciliation_session_failed", {
        purchaseId: purchase.id,
        checkoutSessionId: purchase.sessionId,
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }
  }

  // Also inspect recent Stripe sessions for metadata pointing to purchases that
  // disappeared locally. These are alerts only; never recreate financial records blindly.
  let orphaned = 0;
  const sessions = await stripe.checkout.sessions.list({
    created: { gte: Math.floor((now.getTime() - 24 * 60 * 60 * 1000) / 1000) },
    limit: 100,
  });
  for (const session of sessions.data) {
    const purchaseId = session.metadata?.purchaseId;
    if (!purchaseId || session.payment_status !== "paid") continue;
    const [local] = await database.select({ id: purchases.id })
      .from(purchases).where(eq(purchases.id, purchaseId)).limit(1);
    if (!local) {
      orphaned += 1;
      logger.error("stripe_payment_missing_local_purchase", {
        checkoutSessionId: session.id,
        purchaseId,
        amountTotal: session.amount_total,
        currency: session.currency,
      });
    }
  }

  const result = { inspected, recovered, failures, orphaned };
  logger.info("stripe_payment_reconciliation_completed", result);
  return result;
}
