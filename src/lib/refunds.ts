export type RefundStatus = "partially_refunded" | "refunded";

export function getRefundStatus(amountRefunded: number, originalAmount: number): RefundStatus {
  if (!Number.isSafeInteger(amountRefunded) || !Number.isSafeInteger(originalAmount) ||
      amountRefunded <= 0 || originalAmount <= 0 || amountRefunded > originalAmount) {
    throw new Error("Invalid refund amounts");
  }
  return amountRefunded === originalAmount ? "refunded" : "partially_refunded";
}

/** Stripe refund events can arrive out of order; cumulative totals must never move backwards. */
export function mergeRefundedAmount(current: number, incoming: number, originalAmount: number): number {
  if (!Number.isSafeInteger(current) || !Number.isSafeInteger(incoming) ||
      !Number.isSafeInteger(originalAmount) || current < 0 || incoming < 0 ||
      originalAmount <= 0 || current > originalAmount || incoming > originalAmount) {
    throw new Error("Invalid refund amounts");
  }
  return Math.max(current, incoming);
}

export function validateRefundRequest(amount: number, remaining: number): void {
  if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(remaining) ||
      remaining <= 0 || amount > remaining) {
    throw new Error("Refund amount must be a positive integer within the remaining refundable balance");
  }
}

export function shouldRevokeAccess(status: RefundStatus): boolean {
  return status === "refunded";
}
