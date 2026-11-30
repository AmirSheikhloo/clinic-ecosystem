import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isValidHhMm, sanitizeTimeRangeForFilter, timeRangeError, normalizeTimeSegment } from "./TimeRangeField";

describe("TimeRangeField helpers", () => {
  it("accepts 24h HH:mm without seconds", () => {
    assert.equal(isValidHhMm("09:30"), true);
    assert.equal(isValidHhMm("23:59"), true);
    assert.equal(isValidHhMm(""), true);
    assert.equal(isValidHhMm("9:30"), false);
    assert.equal(isValidHhMm("09:30:00"), false);
  });

  it("rejects inverted ranges when enforceOrder", () => {
    assert.match(timeRangeError({ from: "14:00", to: "10:00" }) ?? "", /شروع/);
    assert.equal(timeRangeError({ from: "10:00", to: "14:00" }), null);
  });

  it("sanitizes invalid values before backend filters", () => {
    assert.deepEqual(sanitizeTimeRangeForFilter({ from: "14:00", to: "10:00" }), { from: "", to: "" });
    assert.deepEqual(sanitizeTimeRangeForFilter({ from: "ab", to: "12:00" }), { from: "", to: "12:00" });
    assert.deepEqual(sanitizeTimeRangeForFilter({ from: "08:00", to: "12:00" }), {
      from: "08:00",
      to: "12:00",
    });
  });
});

it("normalizes midnight and rejects out-of-range segments", () => {
  assert.equal(normalizeTimeSegment("۲۴", "hour"), "00");
  assert.equal(normalizeTimeSegment("30", "hour"), null);
  assert.equal(normalizeTimeSegment("60", "minute"), null);
  assert.equal(normalizeTimeSegment("۵۹", "minute"), "59");
  assert.equal(normalizeTimeSegment("3", "hour"), "3");
  assert.equal(normalizeTimeSegment("", "minute"), "");
});
