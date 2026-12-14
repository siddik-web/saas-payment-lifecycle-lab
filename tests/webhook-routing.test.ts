import { describe, expect, it } from "vitest";
import type Stripe from "stripe";
import { routeStripeEvent } from "../src/lib/webhook-routing";

function stripeEvent(type: string, object: Record<string, unknown>): Stripe.Event {
  return {
    id: "evt_test_123",
    object: "event",
    api_version: "2025-01-27.acacia",
    created: 1,
    data: { object },
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
  } as unknown as Stripe.Event;
}

describe("Stripe webhook routing", () => {
  it("routes successful checkout events to the completion job", () => {
    const routed = routeStripeEvent(stripeEvent("checkout.session.completed", {
      id: "cs_test_123",
    }));

    expect(routed).toEqual({
      id: "evt_test_123",
      name: "payment/checkout.completed",
      data: { sessionId: "cs_test_123", stripeEventId: "evt_test_123" },
    });
  });

  it("routes expired checkout sessions", () => {
    const routed = routeStripeEvent(stripeEvent("checkout.session.expired", {
      id: "cs_expired_123",
    }));

    expect(routed?.name).toBe("stripe/checkout.expired");
    expect(routed?.data).toMatchObject({ sessionId: "cs_expired_123" });
  });

  it("routes refunds using the payment intent and cumulative refunded amount", () => {
    const routed = routeStripeEvent(stripeEvent("charge.refunded", {
      id: "ch_test_123",
      payment_intent: "pi_test_123",
      amount: 1900,
      amount_refunded: 700,
    }));

    expect(routed?.name).toBe("stripe/refund.updated");
    expect(routed?.data).toMatchObject({
      paymentIntentId: "pi_test_123",
      amountRefunded: 700,
      originalAmount: 1900,
    });
  });

  it("routes subscription lifecycle events to the subscription sync job", () => {
    const routed = routeStripeEvent(stripeEvent("customer.subscription.updated", { id: "sub_test_123" }));
    expect(routed?.name).toBe("stripe/subscription.sync");
    expect(routed?.data).toMatchObject({ subscriptionId: "sub_test_123" });
  });

  it("routes invoice payment success and failure to refresh subscription state", () => {
    const failed = routeStripeEvent(stripeEvent("invoice.payment_failed", { id: "in_failed", subscription: "sub_test_123" }));
    const paid = routeStripeEvent(stripeEvent("invoice.payment_succeeded", { id: "in_paid", subscription: { id: "sub_test_456" } }));
    expect(failed?.data.subscriptionId).toBe("sub_test_123");
    expect(paid?.data.subscriptionId).toBe("sub_test_456");
  });

  it("ignores unsupported events and refunds without a payment intent", () => {
    expect(routeStripeEvent(stripeEvent("customer.created", { id: "cus_123" }))).toBeNull();
    expect(routeStripeEvent(stripeEvent("charge.refunded", {
      id: "ch_test_123",
      payment_intent: null,
      amount: 1900,
      amount_refunded: 700,
    }))).toBeNull();
  });
});
