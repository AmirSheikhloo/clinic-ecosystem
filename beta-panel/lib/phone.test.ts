import assert from "node:assert/strict";
import test from "node:test";
import { normalizePhoneInput } from "./phone";

test("normalizePhoneInput converts Persian digits and keeps string form", () => {
  assert.equal(normalizePhoneInput("۰۹۱۲۳۴۵۶۷۸۹"), "09123456789");
  assert.equal(normalizePhoneInput("٠٩١٢١٢٣٤٥٦٧"), "09121234567");
});

test("normalizePhoneInput keeps leading plus and rejects mid-string plus", () => {
  assert.equal(normalizePhoneInput("+989121234567"), "+989121234567");
  assert.equal(normalizePhoneInput("09+12"), "0912");
});

test("normalizePhoneInput preserves leading zeroes as string", () => {
  const normalized = normalizePhoneInput("0912");
  assert.equal(normalized, "0912");
  assert.equal(typeof normalized, "string");
  assert.equal(normalized.startsWith("0"), true);
});
