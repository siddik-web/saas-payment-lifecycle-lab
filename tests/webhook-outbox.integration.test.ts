import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type Stripe from "stripe";
import { eq } from "drizzle-orm";
import { purchases, stripeEvents, users, webhookOutbox } from "../src/db/schema";
import { dispatchPendingWebhookOutbox, dispatchWebhookOutboxEntry, persistVerifiedStripeEvent } from "../src/lib/webhook-outbox";
import { markCheckoutAbandoned } from "../src/lib/purchase-state";
import type { RoutedWebhookEvent } from "../src/lib/webhook-routing";

const databaseEnabled = Boolean(process.env.DATABASE_URL);

describe.skipIf(!databaseEnabled)("webhook outbox PostgreSQL integration", () => {
  let database: typeof import("../src/db").db;
  let pool: typeof import("../src/db").pool;

  beforeAll(async () => {
    const connection = await import("../src/db");
    database = connection.db;
    pool = connection.pool;
  });

  beforeEach(async () => {
    await database.delete(webhookOutbox);
    await database.delete(stripeEvents);
    await database.delete(purchases);
    await database.delete(users);
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  function event(id: string, type = "checkout.session.completed"): Stripe.Event {
    return {
      id,
      object: "event",
      api_version: "2025-01-27.acacia",
      created: 1,
      data: { object: { id: `cs_${id}` } },
      livemode: false,
      pending_webhooks: 1,
      request: { id: null, idempotency_key: null },
      type,
    } as Stripe.Event;
  }

  function routed(id: string): RoutedWebhookEvent {
    return {
      id,
      name: "payment/checkout.completed",
      data: { sessionId: `cs_${id}`, stripeEventId: id },
    };
  }

  it("persists one inbox and outbox record when Stripe redelivers concurrently", async () => {
    const stripeEvent = event("evt_duplicate");
    const results = await Promise.all(
      Array.from({ length: 8 }, () => persistVerifiedStripeEvent(database, stripeEvent, routed(stripeEvent.id))),
    );

    const inbox = await database.select().from(stripeEvents).where(eq(stripeEvents.id, stripeEvent.id));
    const outbox = await database.select().from(webhookOutbox).where(eq(webhookOutbox.stripeEventId, stripeEvent.id));

    expect(inbox).toHaveLength(1);
    expect(outbox).toHaveLength(1);
    expect(results.filter(Boolean)).toHaveLength(8);
  });

  it("allows only one concurrent dispatcher to claim and send an outbox row", async () => {
    const stripeEvent = event("evt_concurrent");
    const entry = await persistVerifiedStripeEvent(database, stripeEvent, routed(stripeEvent.id));
    expect(entry).toBeTruthy();

    let sends = 0;
    const send = async () => {
      sends += 1;
      await new Promise((resolve) => setTimeout(resolve, 40));
    };

    const results = await Promise.all(
      Array.from({ length: 6 }, () => dispatchWebhookOutboxEntry(database, entry!.id, send)),
    );

    expect(results.filter((result) => result.claimed)).toHaveLength(1);
    expect(results.filter((result) => result.dispatched)).toHaveLength(1);
    expect(sends).toBe(1);

    const [saved] = await database.select().from(webhookOutbox).where(eq(webhookOutbox.id, entry!.id));
    expect(saved?.status).toBe("dispatched");
    expect(saved?.attempts).toBe(1);
  });

  it("reclaims a processing row after its dispatch lease expires", async () => {
    const stripeEvent = event("evt_stale_lease");
    const entry = await persistVerifiedStripeEvent(database, stripeEvent, routed(stripeEvent.id));
    const now = new Date();
    await database.update(webhookOutbox).set({
      status: "processing",
      lockedAt: new Date(now.getTime() - 10 * 60 * 1000),
    }).where(eq(webhookOutbox.id, entry!.id));

    const result = await dispatchWebhookOutboxEntry(database, entry!.id, async () => undefined, now);
    expect(result).toMatchObject({ claimed: true, dispatched: true });
  });

  it("dispatches older pending rows before newer rows", async () => {
    const first = event("evt_arrived_first");
    const second = event("evt_arrived_second");
    const firstEntry = await persistVerifiedStripeEvent(database, first, routed(first.id));
    const secondEntry = await persistVerifiedStripeEvent(database, second, routed(second.id));

    const earlier = new Date(Date.now() - 60_000);
    await database.update(webhookOutbox).set({ createdAt: earlier })
      .where(eq(webhookOutbox.id, firstEntry!.id));
    await database.update(webhookOutbox).set({ createdAt: new Date() })
      .where(eq(webhookOutbox.id, secondEntry!.id));

    const sent: string[] = [];
    const summary = await dispatchPendingWebhookOutbox(
      database,
      async (queuedEvent) => { sent.push(queuedEvent.id); },
    );

    expect(sent).toEqual([first.id, second.id]);
    expect(summary).toMatchObject({ scanned: 2, claimed: 2, dispatched: 2, failed: 0 });
  });

  it("does not let a late checkout-expired event downgrade a completed purchase", async () => {
    await database.insert(users).values({
      id: "user_out_of_order",
      email: "out-of-order@example.test",
    });
    await database.insert(purchases).values({
      id: "purchase_out_of_order",
      userId: "user_out_of_order",
      email: "out-of-order@example.test",
      stripeCheckoutSessionId: "cs_out_of_order",
      stripePriceId: "price_test",
      status: "completed",
      accessGranted: true,
    });

    const changed = await markCheckoutAbandoned(database, "cs_out_of_order");
    const [purchase] = await database.select().from(purchases)
      .where(eq(purchases.id, "purchase_out_of_order"));

    expect(changed).toBe(false);
    expect(purchase?.status).toBe("completed");
    expect(purchase?.accessGranted).toBe(true);
  });
});
