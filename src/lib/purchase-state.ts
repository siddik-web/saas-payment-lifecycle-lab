import { and, eq } from "drizzle-orm";
import type { db } from "../db";
import { purchases } from "../db/schema";

type PaymentDb = typeof db;

/**
 * Expiry is a lower-priority transition than a completed payment. A late
 * checkout.session.expired event must never downgrade an already-paid purchase.
 */
export async function markCheckoutAbandoned(database: PaymentDb, sessionId: string) {
  const [updated] = await database.update(purchases).set({
    status: "abandoned",
    updatedAt: new Date(),
  }).where(and(
    eq(purchases.stripeCheckoutSessionId, sessionId),
    eq(purchases.status, "pending"),
  )).returning({ id: purchases.id });

  return Boolean(updated);
}
