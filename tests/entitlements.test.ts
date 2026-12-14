import { describe, expect, it } from "vitest";
import { resolveEntitlements, utcMonthStart } from "../src/lib/entitlements";

const proPrice = "price_pro_test";
const active = { stripePriceId: proPrice, status: "active", currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z") };

describe("subscription entitlements", () => {
  it("grants Pro features to an active matching subscription", () => {
    const result = resolveEntitlements(active, proPrice, new Date("2026-12-01T00:00:00.000Z"));
    expect(result.plan).toBe("pro");
    expect(result.features.advanced_exports).toBe(true);
    expect(result.features.api_access).toBe(true);
    expect(result.features.monthly_exports.limit).toBe(1_000);
  });
  it("keeps access during a scheduled cancellation paid period", () => { expect(resolveEntitlements(active, proPrice).plan).toBe("pro"); });
  it.each(["canceled", "unpaid", "incomplete", "past_due"])("revokes Pro access for %s", (status) => {
    expect(resolveEntitlements({ ...active, status }, proPrice).plan).toBe("free");
  });
  it("does not grant Pro for a different Stripe Price", () => { expect(resolveEntitlements(active, "price_other").plan).toBe("free"); });
  it("downgrades when the paid-through period ends", () => {
    expect(resolveEntitlements(active, proPrice, new Date("2027-01-01T00:00:00.000Z")).plan).toBe("free");
  });
  it("gives Free accounts three monthly exports", () => {
    const result = resolveEntitlements(null, proPrice);
    expect(result.plan).toBe("free");
    expect(result.features.advanced_exports).toBe(false);
    expect(result.features.monthly_exports.limit).toBe(3);
  });
  it("starts quota windows at UTC month boundaries", () => {
    expect(utcMonthStart(new Date("2026-12-14T18:25:00.000Z")).toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });
});