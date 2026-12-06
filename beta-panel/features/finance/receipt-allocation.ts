/** UI request construction only. PostgreSQL/server validation remains authoritative. */
type Line = {
  id: string;
  line_status: string;
  patient_payable_amount: number;
  adjustment_delta_irr?: number;
};

type Allocation = {
  invoice_line_id: string;
  allocation_kind: string;
  amount_irr: number;
};

/** Do not infer a refundable balance from the original gross receipt. */
export function refundableForApply(entry: {
  allocation_kind: string;
  payment_method: string;
  amount_irr: number;
  refundable_irr?: number;
}): number {
  const amount = entry.refundable_irr;
  if (entry.allocation_kind !== "APPLY" || !["CASH", "POS", "MANUAL_CARD_TRANSFER"].includes(entry.payment_method)) return 0;
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || !Number.isSafeInteger(entry.amount_irr)) return 0;
  return amount > 0 && amount <= entry.amount_irr ? amount : 0;
}

/** Allocate only against current ACTIVE line obligations, in integer IRR. */
export function allocateOutstanding(
  amount: number,
  lines: Line[],
  history: Allocation[],
): Array<{ invoice_line_id: string; amount_irr: number }> | null {
  if (!Number.isSafeInteger(amount) || amount <= 0) return null;
  let remaining = amount;
  const out: Array<{ invoice_line_id: string; amount_irr: number }> = [];
  const seen = new Set<string>();
  for (const line of lines) {
    if (line.line_status !== "ACTIVE") continue;
    if (seen.has(line.id)) return null;
    seen.add(line.id);
    const delta = line.adjustment_delta_irr ?? 0;
    if (!Number.isSafeInteger(line.patient_payable_amount) || !Number.isSafeInteger(delta)) return null;
    const effective = line.patient_payable_amount + delta;
    if (!Number.isSafeInteger(effective) || effective < 0) return null;
    let net = 0;
    for (const entry of history) {
      if (entry.invoice_line_id !== line.id) continue;
      if (!Number.isSafeInteger(entry.amount_irr) || entry.amount_irr < 0) return null;
      if (entry.allocation_kind === "APPLY") net += entry.amount_irr;
      else if (entry.allocation_kind === "REVERSE") net -= entry.amount_irr;
      else return null;
      if (!Number.isSafeInteger(net)) return null;
    }
    if (net < 0 || net > effective) return null;
    const take = Math.min(remaining, effective - net);
    if (take > 0) {
      out.push({ invoice_line_id: line.id, amount_irr: take });
      remaining -= take;
    }
  }
  return remaining === 0 && out.length > 0 ? out : null;
}


export type StaffPaymentMethod = "CASH" | "POS" | "MANUAL_CARD_TRANSFER";
export const STAFF_PAYMENT_METHODS: StaffPaymentMethod[] = ["CASH", "POS", "MANUAL_CARD_TRANSFER"];

export function refundMethods(originalMethod: string): StaffPaymentMethod[] {
  return originalMethod === "POS" ? ["CASH", "POS", "MANUAL_CARD_TRANSFER"] : ["CASH", "MANUAL_CARD_TRANSFER"];
}

export function defaultRefundMethod(effective: string, original: string): StaffPaymentMethod {
  if (effective === "MANUAL_CARD_TRANSFER") return "MANUAL_CARD_TRANSFER";
  return effective === "POS" && original === "POS" ? "POS" : "CASH";
}
