export type RefundStatus = "partially_refunded" | "refunded";

export function getRefundStatus(amountRefunded: number, originalAmount: number): RefundStatus {
  if (
    !Number.isSafeInteger(amountRefunded) ||
    !Number.isSafeInteger(originalAmount) ||
    amountRefunded <= 0 ||
    originalAmount <= 0 ||
    amountRefunded > originalAmount
  ) {
    throw new Error("Invalid refund amounts");
  }

  return amountRefunded === originalAmount ? "refunded" : "partially_refunded";
}

export function shouldRevokeAccess(status: RefundStatus): boolean {
  return status === "refunded";
}
