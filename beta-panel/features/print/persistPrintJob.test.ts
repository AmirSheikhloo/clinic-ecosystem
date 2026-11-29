import assert from "node:assert/strict";
import { test } from "node:test";
import { isUuid, TEST_PRINT_INVOICE_PLACEHOLDER } from "./persistPrintJob";

test("isUuid accepts canonical UUIDs", () => {
  assert.equal(isUuid("71900c40-30a4-4029-8d34-481bde7c888e"), true);
  assert.equal(isUuid(TEST_PRINT_INVOICE_PLACEHOLDER), true);
});

test("isUuid rejects local print/batch placeholders", () => {
  assert.equal(isUuid("pj-abc"), false);
  assert.equal(isUuid("batch-123"), false);
  assert.equal(isUuid("test"), false);
  assert.equal(isUuid(""), false);
  assert.equal(isUuid(null), false);
});
