import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { coverageKindFa } from "./insurance-catalog";

describe("coverageKindFa", () => {
  it("maps coverage kinds to Persian labels", () => {
    assert.equal(coverageKindFa("BASIC"), "پایه");
    assert.equal(coverageKindFa("SUPPLEMENTARY"), "تکمیلی");
    assert.equal(coverageKindFa("NONE"), "آزاد");
    assert.equal(coverageKindFa("UNKNOWN"), "نامشخص");
  });
});
