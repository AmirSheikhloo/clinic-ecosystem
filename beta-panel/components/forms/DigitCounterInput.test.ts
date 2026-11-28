import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { digitCounterState } from "./DigitCounterInput";

describe("digitCounterState", () => {
  it("national id empty shows remaining 10", () => {
    const s = digitCounterState("national_id", "");
    assert.equal(s.target, 10);
    assert.equal(s.remaining, 10);
    assert.equal(s.valid, false);
    assert.equal(s.invalid, false);
  });

  it("national id decreases remaining and validates checksum", () => {
    const partial = digitCounterState("national_id", "001");
    assert.equal(partial.remaining, 7);
    assert.equal(partial.valid, false);
    // Known-valid checksum fixture from lib/national-id.test.ts.
    const valid = digitCounterState("national_id", "0013542419");
    assert.equal(valid.remaining, 0);
    assert.equal(valid.valid, true);
    assert.equal(valid.invalid, false);
    const bad = digitCounterState("national_id", "1234567890");
    assert.equal(bad.invalid, true);
  });

  it("phone requires 09 prefix and length 11", () => {
    const empty = digitCounterState("phone", "");
    assert.equal(empty.remaining, 11);
    assert.equal(empty.invalid, false);
    const badPrefix = digitCounterState("phone", "08123456789");
    assert.equal(badPrefix.invalid, true);
    const ok = digitCounterState("phone", "09121234567");
    assert.equal(ok.valid, true);
    assert.equal(ok.remaining, 0);
  });
});
