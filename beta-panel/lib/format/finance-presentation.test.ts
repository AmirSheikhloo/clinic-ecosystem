import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { financeTone, financeStatusIcon } from "./finance-presentation";
describe("semantic finance presentation", () => {
  it("uses distinct settlement, unpaid and partial tones", () => {
    assert.equal(financeTone("PAID"), "paid");
    assert.equal(financeTone("UNPAID"), "unpaid");
    assert.equal(financeTone("PARTIAL"), "partial");
    assert.equal(new Set(["PAID","UNPAID","PARTIAL"].map(financeStatusIcon)).size, 3);
  });
  it("distinguishes refund, no-payment, zero payable and unknown", () => {
    assert.equal(financeTone("FULL_REFUND"), "refund");
    assert.equal(financeTone("PARTIAL_REFUND"), "refund");
    assert.equal(financeTone("NO_PAYMENT"), "neutral");
    assert.equal(financeTone("ZERO_PAYABLE"), "neutral");
    assert.equal(financeTone("UNKNOWN"), "review");
    assert.equal(financeTone(undefined), "review");
    assert.equal(financeTone("REFUND_PENDING"), "review");
  });
});
