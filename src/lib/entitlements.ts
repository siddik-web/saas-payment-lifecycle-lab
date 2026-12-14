import type { Subscription } from "../db/schema";

export type PlanName = "free" | "pro";
export type UserEntitlements = {
  plan: PlanName;
  subscriptionStatus: string | null;
  features: { advanced_exports: boolean; api_access: boolean; monthly_exports: { limit: number } };
};

export const FREE_MONTHLY_EXPORT_LIMIT = 3;
export const PRO_MONTHLY_EXPORT_LIMIT = 1_000;

export function resolveEntitlements(
  subscription: Pick<Subscription, "stripePriceId" | "status" | "currentPeriodEnd"> | null,
  configuredProPriceId: string | undefined,
  now = new Date(),
): UserEntitlements {
  const paidThrough = subscription?.currentPeriodEnd;
  const isPro = Boolean(subscription && configuredProPriceId &&
    subscription.stripePriceId === configuredProPriceId &&
    ["active", "trialing"].includes(subscription.status) &&
    (!paidThrough || paidThrough.getTime() > now.getTime()));
  return {
    plan: isPro ? "pro" : "free",
    subscriptionStatus: subscription?.status ?? null,
    features: { advanced_exports: isPro, api_access: isPro,
      monthly_exports: { limit: isPro ? PRO_MONTHLY_EXPORT_LIMIT : FREE_MONTHLY_EXPORT_LIMIT } },
  };
}

export function utcMonthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export function isKnownUsageFeature(key: string): key is "monthly_exports" {
  return key === "monthly_exports";
}