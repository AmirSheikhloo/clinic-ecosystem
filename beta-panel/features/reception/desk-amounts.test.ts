import assert from "node:assert/strict";
import { test } from "node:test";
import { deskTotals, splitDue } from "./desk-amounts";
import type { DraftServiceLine } from "./types";
const rows = [
  { priceIrr: 105, discountIrr: 5 },
  { priceIrr: 50, discountIrr: 60 },
  { priceIrr: 200 },
] as DraftServiceLine[];
test("discount the remaining amount after clamping each individual discount", () => {
  assert.deepEqual(deskTotals(rows, { mode: "percent", bps: 1000, fixed: 0 }), {
    gross: 355,
    cuts: [15, 50, 20],
    lineCut: 55,
    globalCut: 30,
    totalCut: 85,
    payable: 270,
  });
});
test("proportional discounts conserve whole rials and cannot cause a negative charge", () => {
  for (let fixed = 0; fixed <= 360; fixed++) {
    const { cuts, payable, totalCut } = deskTotals(rows, { mode: "fixed", fixed, bps: 0 });
    assert.equal(totalCut, 55 + Math.min(fixed, 300));
    assert.equal(payable, 355 - totalCut);
    assert.ok(cuts.every((n, i) => Number.isInteger(n) && n <= rows[i].priceIrr));
  }
});
test("each split input excludes itself from the available remainder", () => {
  const tender = { CASH: 150, POS: 20, MANUAL_CARD_TRANSFER: 30 };
  assert.equal(splitDue(tender, 220, "POS"), 40);
  assert.equal(splitDue(tender, 220), 20);
  assert.equal(splitDue(tender, 190), 0);
});
