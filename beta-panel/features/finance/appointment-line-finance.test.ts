import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { appointmentLineFinanceStatus } from "./appointment-line-finance";

describe("appointment line finance presentation", () => {
  const status = (payable: number, paid: number, refundedTotal = 0, hasHistory = paid > 0 || refundedTotal > 0, refundHistoryKnown = true) =>
    appointmentLineFinanceStatus({ payable, paid, refundedTotal, hasHistory, refundHistoryKnown });
  it("preserves unpaid debt, partial payment and settled payment", () => {
    assert.equal(status(100, 0), "UNPAID");
    assert.equal(status(100, 40), "PARTIAL");
    assert.equal(status(100, 100), "PAID");
  });
  it("does not confuse full and partial refunds with newly unpaid debt", () => {
    assert.equal(status(100, 0, 100), "FULL_REFUND");
    assert.equal(status(100, 60, 40), "PARTIAL_REFUND");
    assert.equal(status(40, 20, 100), "PARTIAL_REFUND");
  });
  it("does not infer absence from reversed history or missing refund data", () => {
    assert.equal(status(0, 0), "ZERO_PAYABLE");
    assert.equal(status(0, 0, 0, true), "UNKNOWN");
    assert.equal(status(100, 0, 0, false, false), "UNKNOWN");
    assert.equal(status(-1, 0), "UNKNOWN");
  });
});
