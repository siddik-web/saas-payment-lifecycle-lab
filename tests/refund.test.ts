import { describe, expect, it } from "vitest";
import { getRefundStatus, mergeRefundedAmount, shouldRevokeAccess, validateRefundRequest } from "../src/lib/refunds";

describe("refund lifecycle rules", () => {
  it("marks an exact full refund as refunded and revokes access", () => {
    const status = getRefundStatus(1900, 1900);
    expect(status).toBe("refunded");
    expect(shouldRevokeAccess(status)).toBe(true);
  });

  it("marks a partial refund separately and preserves access", () => {
    const status = getRefundStatus(500, 1900);
    expect(status).toBe("partially_refunded");
    expect(shouldRevokeAccess(status)).toBe(false);
  });

  it("accepts a one-minor-unit partial refund", () => {
    expect(getRefundStatus(1, 1900)).toBe("partially_refunded");
  });

  it.each([
    [0, 1900],
    [-1, 1900],
    [1901, 1900],
    [100, 0],
    [1.5, 1900],
    [Number.NaN, 1900],
    [Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER + 1],
  ])("rejects invalid refund amounts (%s of %s)", (refunded, original) => {
    expect(() => getRefundStatus(refunded, original)).toThrow("Invalid refund amounts");
  });
  it("accumulates multiple partial refunds until the full amount is reached", () => {
    const original = 1900;
    let refunded = 0;
    refunded = mergeRefundedAmount(refunded, 500, original);
    expect(getRefundStatus(refunded, original)).toBe("partially_refunded");
    expect(shouldRevokeAccess(getRefundStatus(refunded, original))).toBe(false);

    refunded = mergeRefundedAmount(refunded, 1200, original);
    expect(refunded).toBe(1200);
    expect(getRefundStatus(refunded, original)).toBe("partially_refunded");

    refunded = mergeRefundedAmount(refunded, 1900, original);
    expect(refunded).toBe(1900);
    expect(getRefundStatus(refunded, original)).toBe("refunded");
    expect(shouldRevokeAccess(getRefundStatus(refunded, original))).toBe(true);
  });

  it("does not move cumulative refunds backwards for out-of-order webhook events", () => {
    expect(mergeRefundedAmount(1200, 500, 1900)).toBe(1200);
  });

  it("rejects refund requests above the remaining refundable balance", () => {
    expect(() => validateRefundRequest(701, 700)).toThrow("Refund amount");
    expect(() => validateRefundRequest(0, 700)).toThrow("Refund amount");
    expect(() => validateRefundRequest(700, 700)).not.toThrow();
  });

});
