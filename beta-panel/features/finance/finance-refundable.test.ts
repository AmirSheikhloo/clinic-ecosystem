import assert from "node:assert/strict";
import { describe, it } from "node:test";

/** Mirror FinanceView refundableForApply — APPLY minus REVERSE on the same line. */
function refundableForApply(
  allocations: Array<{ allocation_kind: string; invoice_line_id: string; amount_irr: number }>,
  apply: { invoice_line_id: string; amount_irr: number },
): number {
  const reversed = allocations
    .filter((a) => a.allocation_kind === "REVERSE" && a.invoice_line_id === apply.invoice_line_id)
    .reduce((sum, a) => sum + a.amount_irr, 0);
  return Math.max(0, apply.amount_irr - reversed);
}

describe("finance refundable amount", () => {
  it("caps at APPLY after REVERSE and never goes negative", () => {
    const allocations = [
      { allocation_kind: "APPLY", invoice_line_id: "L1", amount_irr: 100_000 },
      { allocation_kind: "REVERSE", invoice_line_id: "L1", amount_irr: 40_000 },
      { allocation_kind: "REVERSE", invoice_line_id: "L2", amount_irr: 99_000 },
    ];
    assert.equal(refundableForApply(allocations, { invoice_line_id: "L1", amount_irr: 100_000 }), 60_000);
    assert.equal(
      refundableForApply(
        [
          { allocation_kind: "APPLY", invoice_line_id: "L1", amount_irr: 10_000 },
          { allocation_kind: "REVERSE", invoice_line_id: "L1", amount_irr: 10_000 },
        ],
        { invoice_line_id: "L1", amount_irr: 10_000 },
      ),
      0,
    );
  });
});
