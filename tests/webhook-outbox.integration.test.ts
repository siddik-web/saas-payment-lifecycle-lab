import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type Stripe from "stripe";
import { eq } from "drizzle-orm";
import { purchases, sideEffects, stripeEvents, users, webhookOutbox, usageCounters, subscriptions } from "../src/db/schema";
import { consumeUsage } from "../src/lib/usage";
import { syncStripeSubscription } from "../src/lib/subscriptions";
import { resolveEntitlements } from "../src/lib/entitlements";
import { dispatchPendingWebhookOutbox, dispatchWebhookOutboxEntry, persistVerifiedStripeEvent } from "../src/lib/webhook-outbox";
import { markCheckoutAbandoned } from "../src/lib/purchase-state";
import { runIdempotentSideEffect } from "../src/lib/side-effects";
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
    await database.delete(usageCounters);
    await database.delete(subscriptions);
    await database.delete(sideEffects);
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
  it("runs a completed side effect only once across concurrent retries", async () => {
    let executions = 0;
    const perform = async () => {
      executions += 1;
      await new Promise((resolve) => setTimeout(resolve, 30));
    };
    const results = await Promise.all(Array.from({ length: 6 }, () =>
      runIdempotentSideEffect(database, "email:purchase-123", "purchase_email", perform),
    ));
    expect(executions).toBe(1);
    expect(results.filter((result) => result.status === "completed" && !result.replayed)).toHaveLength(1);
    expect(results.filter((result) => result.status === "in_progress")).toHaveLength(5);
  });

  it("allows a failed side effect to retry with the same idempotency key", async () => {
    await expect(runIdempotentSideEffect(
      database, "email:retry-123", "purchase_email",
      async () => { throw new Error("temporary provider failure"); },
    )).rejects.toThrow("temporary provider failure");
    let retried = 0;
    const result = await runIdempotentSideEffect(
      database, "email:retry-123", "purchase_email",
      async () => { retried += 1; },
    );
    expect(retried).toBe(1);
    expect(result).toMatchObject({ status: "completed", replayed: false });
  });

  it("moves a webhook outbox item to dead letter after ten failed dispatch attempts", async () => {
    const stripeEvent = event("evt_dead_letter");
    const entry = await persistVerifiedStripeEvent(database, stripeEvent, routed(stripeEvent.id));
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await dispatchWebhookOutboxEntry(database, entry!.id,
        async () => { throw new Error("queue unavailable"); },
        new Date(Date.now() + attempt * 1000));
    }
    const [saved] = await database.select().from(webhookOutbox).where(eq(webhookOutbox.id, entry!.id));
    expect(saved?.status).toBe("dead_letter");
    expect(saved?.attempts).toBe(10);
    const summary = await dispatchPendingWebhookOutbox(database, async () => undefined);
    expect(summary.scanned).toBe(0);
  });

  it("enforces monthly usage limits under concurrent requests", async () => {
    await database.insert(users).values({ id: "usage_limit_user", email: "usage-limit@example.test" });
    const now = new Date("2026-12-14T12:00:00.000Z");
    const results = await Promise.all(Array.from({ length: 20 }, () =>
      consumeUsage(database, "usage_limit_user", "monthly_exports", 7, now),
    ));
    expect(results.filter((result) => result.allowed)).toHaveLength(7);
    expect(results.filter((result) => !result.allowed)).toHaveLength(13);
    const [saved] = await database.select().from(usageCounters);
    expect(saved?.used).toBe(7);
    expect(saved?.periodStart.toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });

  it("starts a fresh usage allowance in a new UTC month", async () => {
    await database.insert(users).values({ id: "usage_month_user", email: "usage-month@example.test" });
    const december = await consumeUsage(database, "usage_month_user", "monthly_exports", 1, new Date("2026-12-31T23:59:00.000Z"));
    const january = await consumeUsage(database, "usage_month_user", "monthly_exports", 1, new Date("2027-01-01T00:01:00.000Z"));
    expect(december.allowed).toBe(true);
    expect(january.allowed).toBe(true);
    expect(january.periodStart.toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });


  it("upserts subscription lifecycle updates and resolves Pro access from provider status", async () => {
    await database.insert(users).values({ id: "subscription_user", email: "subscription@example.test" });
    let status: Stripe.Subscription.Status = "active";
    let periodEnd = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;
    const stripe = {
      subscriptions: {
        retrieve: async (id: string) => ({
          id,
          metadata: { userId: "subscription_user" },
          customer: "cus_subscription_test",
          items: { data: [{ price: { id: "price_pro_test" } }] },
          status,
          current_period_end: periodEnd,
          cancel_at_period_end: false,
        }),
      },
    } as unknown as Stripe;

    const active = await syncStripeSubscription(database, stripe, "sub_lifecycle_test");
    expect(active.status).toBe("active");
    const [activeRow] = await database.select().from(subscriptions)
      .where(eq(subscriptions.stripeSubscriptionId, "sub_lifecycle_test"));
    expect(resolveEntitlements(activeRow!, "price_pro_test").plan).toBe("pro");

    status = "past_due";
    await syncStripeSubscription(database, stripe, "sub_lifecycle_test");
    const [pastDueRow] = await database.select().from(subscriptions)
      .where(eq(subscriptions.stripeSubscriptionId, "sub_lifecycle_test"));
    expect(pastDueRow?.status).toBe("past_due");
    expect(resolveEntitlements(pastDueRow!, "price_pro_test").plan).toBe("free");

    status = "canceled";
    periodEnd = Math.floor(Date.now() / 1000) - 60;
    await syncStripeSubscription(database, stripe, "sub_lifecycle_test");
    const rows = await database.select().from(subscriptions)
      .where(eq(subscriptions.stripeSubscriptionId, "sub_lifecycle_test"));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe("canceled");
    expect(resolveEntitlements(rows[0]!, "price_pro_test").plan).toBe("free");
  });

  it("rejects subscription updates without internal user metadata or a recurring price", async () => {
    const stripe = {
      subscriptions: {
        retrieve: async () => ({
          id: "sub_invalid_test",
          metadata: {},
          customer: "cus_invalid_test",
          items: { data: [] },
          status: "active",
          current_period_end: Math.floor(Date.now() / 1000) + 3600,
          cancel_at_period_end: false,
        }),
      },
    } as unknown as Stripe;
    await expect(syncStripeSubscription(database, stripe, "sub_invalid_test"))
      .rejects.toThrow("Subscription is missing required userId metadata or price");
  });

});
