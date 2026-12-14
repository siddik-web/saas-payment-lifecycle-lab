import type Stripe from "stripe";

export type RoutedWebhookEvent = {
  id: string;
  name: "payment/checkout.completed" | "stripe/checkout.expired" | "stripe/refund.updated" | "stripe/subscription.sync";
  data: Record<string, string | number>;
};

export function routeStripeEvent(event: Stripe.Event): RoutedWebhookEvent | null {
  if (
    event.type === "checkout.session.completed" ||
    event.type === "checkout.session.async_payment_succeeded"
  ) {
    const session = event.data.object as Stripe.Checkout.Session;
    return {
      id: event.id,
      name: "payment/checkout.completed",
      data: { sessionId: session.id, stripeEventId: event.id },
    };
  }

  if (event.type === "checkout.session.expired") {
    const session = event.data.object as Stripe.Checkout.Session;
    return {
      id: event.id,
      name: "stripe/checkout.expired",
      data: { sessionId: session.id, stripeEventId: event.id },
    };
  }

  if (event.type === "charge.refunded") {
    const charge = event.data.object as Stripe.Charge;
    const paymentIntentId =
      typeof charge.payment_intent === "string"
        ? charge.payment_intent
        : charge.payment_intent?.id;

    if (!paymentIntentId) return null;

    return {
      id: event.id,
      name: "stripe/refund.updated",
      data: {
        paymentIntentId,
        amountRefunded: charge.amount_refunded,
        originalAmount: charge.amount,
        stripeEventId: event.id,
      },
    };
  }

  if (event.type === "invoice.payment_failed" || event.type === "invoice.payment_succeeded") {
    const invoice = event.data.object as Stripe.Invoice;
    const subscriptionId = typeof invoice.subscription === "string" ? invoice.subscription : invoice.subscription?.id;
    if (!subscriptionId) return null;
    return { id: event.id, name: "stripe/subscription.sync", data: { subscriptionId, stripeEventId: event.id } };
  }

  if (event.type === "customer.subscription.created" || event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    const subscription = event.data.object as Stripe.Subscription;
    return { id: event.id, name: "stripe/subscription.sync", data: { subscriptionId: subscription.id, stripeEventId: event.id } };
  }

  return null;
}
