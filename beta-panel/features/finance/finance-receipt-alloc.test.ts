import assert from "node:assert/strict";
import { describe, it } from "node:test";

/** Mirror FinanceView multi-line receipt allocation (integer IRR). */
function allocateOutstanding(
  outstanding: number,
  lines: Array<{ id: string; patient_payable_amount: number; adjustment_delta_irr?: number }>,
  allocations: Array<{ invoice_line_id: string; allocation_kind: string; amount_irr: number }>,
): Array<{ invoice_line_id: string; amount_irr: number }> | null {
  let remaining = outstanding;
  const out: Array<{ invoice_line_id: string; amount_irr: number }> = [];
  for (const line of lines) {
    if (remaining <= 0) break;
    const applied = allocations
      .filter((a) => a.invoice_line_id === line.id && a.allocation_kind === "APPLY")
      .reduce((s, a) => s + a.amount_irr, 0);
    const reversed = allocations
      .filter((a) => a.invoice_line_id === line.id && a.allocation_kind === "REVERSE")
      .reduce((s, a) => s + a.amount_irr, 0);
    const effective = line.patient_payable_amount + (line.adjustment_delta_irr ?? 0);
    const lineLeft = Math.max(0, effective - (applied - reversed));
    const take = Math.min(remaining, lineLeft);
    if (take > 0) {
      out.push({ invoice_line_id: line.id, amount_irr: take });
      remaining -= take;
    }
  }
  if (out.length === 0 || remaining !== 0) return null;
  return out;
}

describe("finance receipt multi-line allocation", () => {
  it("splits outstanding across lines without float math", () => {
    const result = allocateOutstanding(
      150_000,
      [
        { id: "L1", patient_payable_amount: 100_000 },
        { id: "L2", patient_payable_amount: 100_000 },
      ],
      [],
    );
    assert.deepEqual(result, [
      { invoice_line_id: "L1", amount_irr: 100_000 },
      { invoice_line_id: "L2", amount_irr: 50_000 },
    ]);
  });

  it("respects prior APPLY − REVERSE on a line", () => {
    const result = allocateOutstanding(
      60_000,
      [{ id: "L1", patient_payable_amount: 100_000 }],
      [
        { invoice_line_id: "L1", allocation_kind: "APPLY", amount_irr: 40_000 },
        { invoice_line_id: "L1", allocation_kind: "REVERSE", amount_irr: 0 },
      ],
    );
    assert.deepEqual(result, [{ invoice_line_id: "L1", amount_irr: 60_000 }]);
  });

  it("returns null when outstanding cannot be fully allocated", () => {
    assert.equal(
      allocateOutstanding(200_000, [{ id: "L1", patient_payable_amount: 50_000 }], []),
      null,
    );
  });

  it("includes adjustment_delta_irr in line capacity", () => {
    const result = allocateOutstanding(
      80_000,
      [{ id: "L1", patient_payable_amount: 100_000, adjustment_delta_irr: -20_000 }],
      [],
    );
    assert.deepEqual(result, [{ invoice_line_id: "L1", amount_irr: 80_000 }]);
  });
});
