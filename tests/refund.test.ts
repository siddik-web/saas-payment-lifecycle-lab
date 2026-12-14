import { describe, expect, it } from "vitest";

function getRefundStatus(amountRefunded: number, originalAmount: number) {
  if (amountRefunded <= 0 || originalAmount <= 0 || amountRefunded > originalAmount) {
    throw new Error("Invalid refund amounts");
  }
  return amountRefunded === originalAmount ? "refunded" : "partially_refunded";
}

describe("refund state", () => {
  it("marks a full refund as refunded", () => {
    expect(getRefundStatus(1900, 1900)).toBe("refunded");
  });

  it("marks a partial refund separately", () => {
    expect(getRefundStatus(500, 1900)).toBe("partially_refunded");
  });

  it("rejects invalid refund amounts", () => {
    expect(() => getRefundStatus(2000, 1900)).toThrow("Invalid refund amounts");
  });
});
