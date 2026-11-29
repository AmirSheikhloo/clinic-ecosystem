/** Display-only classification of an already authorized appointment line; never writes ledger facts. */
export function appointmentLineFinanceStatus(input: {
  payable: number;
  paid: number;
  refundedTotal: number;
  hasHistory: boolean;
  refundHistoryKnown: boolean;
}): string {
  const { payable, paid, refundedTotal, hasHistory, refundHistoryKnown } = input;
  if (![payable, paid, refundedTotal].every(Number.isSafeInteger) || payable < 0 || paid < 0 || refundedTotal < 0) return "UNKNOWN";
  if (!refundHistoryKnown) return "UNKNOWN";
  if (refundedTotal > 0) return paid === 0 ? "FULL_REFUND" : "PARTIAL_REFUND";
  if (paid === 0 && payable === 0) return hasHistory ? "UNKNOWN" : "ZERO_PAYABLE";
  if (paid === 0) return "UNPAID";
  return paid >= payable ? "PAID" : "PARTIAL";
}
