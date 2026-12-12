import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { allocateOutstanding } from "./receipt-allocation";

describe("finance receipt multi-line allocation", () => {
  it("splits outstanding across lines without float math", () => {
    const result = allocateOutstanding(
      150_000,
      [
        { id: "L1", line_status: "ACTIVE", patient_payable_amount: 100_000 },
        { id: "L2", line_status: "ACTIVE", patient_payable_amount: 100_000 },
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
      [{ id: "L1", line_status: "ACTIVE", patient_payable_amount: 100_000 }],
      [
        { invoice_line_id: "L1", allocation_kind: "APPLY", amount_irr: 40_000 },
        { invoice_line_id: "L1", allocation_kind: "REVERSE", amount_irr: 0 },
      ],
    );
    assert.deepEqual(result, [{ invoice_line_id: "L1", amount_irr: 60_000 }]);
  });

  it("returns null when outstanding cannot be fully allocated", () => {
    assert.equal(
      allocateOutstanding(200_000, [{ id: "L1", line_status: "ACTIVE", patient_payable_amount: 50_000 }], []),
      null,
    );
  });

  it("never allocates to inactive or unknown lines", () => {
    assert.deepEqual(allocateOutstanding(70, [
      { id: "old", line_status: "VOIDED", patient_payable_amount: 999 },
      { id: "L1", line_status: "ACTIVE", patient_payable_amount: 70 },
    ], []), [{ invoice_line_id: "L1", amount_irr: 70 }]);
    assert.equal(allocateOutstanding(71, [{ id: "L1", line_status: "ACTIVE", patient_payable_amount: 70 }], []), null);
  });

  it("rejects fractional, unsafe or contradictory ledger projections", () => {
    const lines = [{ id: "L1", line_status: "ACTIVE", patient_payable_amount: 100 }];
    assert.equal(allocateOutstanding(1.5, lines, []), null);
    assert.equal(allocateOutstanding(Number.MAX_SAFE_INTEGER + 1, lines, []), null);
    assert.equal(allocateOutstanding(10, lines, [{ invoice_line_id: "L1", allocation_kind: "REVERSE", amount_irr: 20 }]), null);
  });

  it("includes adjustment_delta_irr in line capacity", () => {
    const result = allocateOutstanding(
      80_000,
      [{ id: "L1", line_status: "ACTIVE", patient_payable_amount: 100_000, adjustment_delta_irr: -20_000 }],
      [],
    );
    assert.deepEqual(result, [{ invoice_line_id: "L1", amount_irr: 80_000 }]);
  });
});
