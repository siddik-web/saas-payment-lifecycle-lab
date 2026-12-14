import { describe, expect, it } from "vitest";
import { getRefundStatus, shouldRevokeAccess } from "../src/lib/refunds";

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
});
