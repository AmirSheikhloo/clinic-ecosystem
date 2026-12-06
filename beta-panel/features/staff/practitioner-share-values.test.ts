import assert from "node:assert/strict";
import { test } from "node:test";
import { parseShareValue, previewFullCollection, shareInputValue } from "./practitioner-share-values";

test("practitioner percentage and fixed Toman amounts convert to integer rules", () => {
  assert.equal(parseShareValue("PERCENT_BPS", "۱۰٫۲۵"), BigInt(1025));
  assert.equal(parseShareValue("PERCENT_BPS", "100.01"), null);
  assert.equal(parseShareValue("PERCENT_BPS", "0"), BigInt(0));
  assert.equal(parseShareValue("FIXED_IRR", "۲۰۰٬۰۰۰"), 2_000_000n);
  assert.equal(parseShareValue("FIXED_IRR", "1.25"), null);
  assert.equal(shareInputValue("PERCENT_BPS", "1025"), "10.25");
  assert.equal(shareInputValue("FIXED_IRR", "2000001"), "200000.1");
});

test("full-collection previews use exact half-up IRR and enforce the gross ceiling", () => {
  assert.equal(previewFullCollection("PERCENT_BPS", BigInt(1000), 10_000_000n), 1_000_000n);
  assert.equal(previewFullCollection("FIXED_IRR", 2_000_000n, 8_000_000n), 2_000_000n);
  assert.equal(previewFullCollection("FIXED_IRR", 2_000_000n, 1_999_999n), null);
  assert.equal(previewFullCollection("PERCENT_BPS", 1000n, 1n), 0n);
  assert.equal(previewFullCollection("PERCENT_BPS", 5000n, 1n), 1n);
});

test("the approved discount examples reproduce both percentage and fixed policies", () => {
  const gross = 10_000_000n;
  const discount = 2_000_000n;
  for (const [kind, value] of [["PERCENT_BPS", 3000n], ["FIXED_IRR", 3_000_000n]] as const) {
    assert.equal(previewFullCollection(kind, value, gross, discount, "AFFECTS_SHARE"), 2_400_000n);
    assert.equal(previewFullCollection(kind, value, gross, discount, "CLINIC_FUNDED"), 3_000_000n);
  }
  assert.equal(previewFullCollection("FIXED_IRR", 9_000_000n, gross, discount, "CLINIC_FUNDED"), 9_000_000n);
  assert.equal(previewFullCollection("FIXED_IRR", 3_000_000n, gross, gross), null);
});
