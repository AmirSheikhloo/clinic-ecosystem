export function appointmentLineFinanceStatus(input: {
  payable: number;
  paid: number;
  received: number;
  refundedTotal: number;
  pending: number;
  hasHistory: boolean;
  refundHistoryKnown: boolean;
}): string {
  const { payable, paid, received, refundedTotal, pending, hasHistory, refundHistoryKnown } = input;
  if (![payable, paid, received, refundedTotal, pending].every(n => Number.isSafeInteger(n) && n >= 0)) return "UNKNOWN";
  if (!refundHistoryKnown || received < refundedTotal) return "UNKNOWN";
  if (pending > 0) return "REFUND_PENDING";
  if (refundedTotal > 0) return received === refundedTotal ? "FULL_REFUND" : "PARTIAL_REFUND";
  if (paid === 0 && payable === 0) return hasHistory ? "UNKNOWN" : "ZERO_PAYABLE";
  if (paid === 0) return "UNPAID";
  return paid >= payable ? "PAID" : "PARTIAL";
}
