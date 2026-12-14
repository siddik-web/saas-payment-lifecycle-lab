import { and, asc, eq, lt, or, sql } from "drizzle-orm";
import type Stripe from "stripe";
import type { db } from "../db";
import { stripeEvents, webhookOutbox } from "../db/schema";
import type { RoutedWebhookEvent } from "./webhook-routing";

type PaymentDb = typeof db;
type OutboxPayload = {
  name: RoutedWebhookEvent["name"];
  data: RoutedWebhookEvent["data"];
};
type EventSender = (event: OutboxPayload & { id: string }) => Promise<unknown>;

const CLAIM_LEASE_MS = 5 * 60 * 1000;
const MAX_DISPATCH_ATTEMPTS = 10;

export async function persistVerifiedStripeEvent(
  database: PaymentDb,
  event: Stripe.Event,
  routed: RoutedWebhookEvent | null,
) {
  return database.transaction(async (tx) => {
    const [inserted] = await tx.insert(stripeEvents)
      .values({ id: event.id, type: event.type })
      .onConflictDoNothing()
      .returning({ id: stripeEvents.id });

    if (!inserted) {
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
}

/**
 * Atomically claims one row. The lease allows recovery after a process crashes
 * while dispatching; only the current lease owner may complete or release it.
 */
export async function dispatchWebhookOutboxEntry(
  database: PaymentDb,
  entryId: string,
  send: EventSender,
  now = new Date(),
) {
  const staleBefore = new Date(now.getTime() - CLAIM_LEASE_MS);
  const [claimed] = await database.update(webhookOutbox).set({
    status: "processing",
    lockedAt: now,
  }).where(and(
    eq(webhookOutbox.id, entryId),
    or(
      eq(webhookOutbox.status, "pending"),
      and(
        eq(webhookOutbox.status, "processing"),
        lt(webhookOutbox.lockedAt, staleBefore),
      ),
    ),
  )).returning();

  if (!claimed) return { claimed: false, dispatched: false };

  try {
    const payload = claimed.payload as OutboxPayload;
    if (!payload.name || !payload.data) {
      throw new Error("Outbox payload is missing an event name or data");
    }

    await send({
      id: claimed.stripeEventId,
      name: payload.name,
      data: payload.data,
    });

    await database.update(webhookOutbox).set({
      status: "dispatched",
      lockedAt: null,
      dispatchedAt: new Date(),
      attempts: sql`${webhookOutbox.attempts} + 1`,
      lastError: null,
    }).where(and(
      eq(webhookOutbox.id, claimed.id),
      eq(webhookOutbox.status, "processing"),
      eq(webhookOutbox.lockedAt, now),
    ));

    return { claimed: true, dispatched: true };
  } catch (error) {
    await database.update(webhookOutbox).set({
      status: sql`case when ${webhookOutbox.attempts} + 1 >= ${MAX_DISPATCH_ATTEMPTS} then 'dead_letter' else 'pending' end`,
      lockedAt: null,
      attempts: sql`${webhookOutbox.attempts} + 1`,
      lastError: error instanceof Error ? error.message.slice(0, 1000) : "Unknown queue error",
    }).where(and(
      eq(webhookOutbox.id, claimed.id),
      eq(webhookOutbox.status, "processing"),
      eq(webhookOutbox.lockedAt, now),
    ));

    return {
      claimed: true,
      dispatched: false,
      error: error instanceof Error ? error.message : "Unknown queue error",
    };
  }
}

export async function dispatchPendingWebhookOutbox(
  database: PaymentDb,
  send: EventSender,
  limit = 50,
  now = new Date(),
) {
  const staleBefore = new Date(now.getTime() - CLAIM_LEASE_MS);
  const candidates = await database.select({ id: webhookOutbox.id })
    .from(webhookOutbox)
    .where(or(
      eq(webhookOutbox.status, "pending"),
      and(
        eq(webhookOutbox.status, "processing"),
        lt(webhookOutbox.lockedAt, staleBefore),
      ),
    ))
    .orderBy(asc(webhookOutbox.createdAt))
    .limit(limit);

  let dispatched = 0;
  let failed = 0;
  let claimed = 0;

  for (const candidate of candidates) {
    const result = await dispatchWebhookOutboxEntry(database, candidate.id, send, now);
    if (!result.claimed) continue;
    claimed += 1;
    if (result.dispatched) dispatched += 1;
    else failed += 1;
  }

  return { scanned: candidates.length, claimed, dispatched, failed };
}
