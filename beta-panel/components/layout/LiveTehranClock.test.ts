import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jalaliDateParts } from "./LiveTehranClock";

describe("jalaliDateParts", () => {
  it("returns Latin day/year and a Persian month without empty fields", () => {
    const parts = jalaliDateParts(new Date("2026-11-28T14:40:00.000Z"));
    assert.match(parts.day, /^\d{1,2}$/);
    assert.match(parts.year, /^\d{4}$/);
    assert.ok(parts.month.length > 0);
    assert.equal(/\d/.test(parts.month), false);
  });
});
