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

test("full-collection previews are exact and do not assume rounding or excess fixed share", () => {
  assert.equal(previewFullCollection("PERCENT_BPS", BigInt(1000), 10_000_000n), 1_000_000n);
  assert.equal(previewFullCollection("FIXED_IRR", 2_000_000n, 8_000_000n), 2_000_000n);
  assert.equal(previewFullCollection("FIXED_IRR", 2_000_000n, 1_999_999n), null);
  assert.equal(previewFullCollection("PERCENT_BPS", BigInt(1000), BigInt(1)), null);
});
