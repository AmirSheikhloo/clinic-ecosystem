import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { completeMobile, completeNationalId, normalizeNameQuery } from "./secure-patient-search";

describe("secure patient search helpers", () => {
  it("normalizes Persian/Arabic yeh/kaf and digits", () => {
    assert.equal(normalizeNameQuery("  علي  كريمي "), "علی کریمی");
    assert.equal(normalizeNameQuery("۰۹۱۲"), "0912");
  });

  it("accepts only complete valid national ids", () => {
    assert.equal(completeNationalId("5258820068"), "5258820068");
    assert.equal(completeNationalId("123"), null);
    assert.equal(completeNationalId("0000000000"), null);
  });

  it("accepts complete IR mobiles", () => {
    assert.equal(completeMobile("09121234567"), "09121234567");
    assert.equal(completeMobile("9121234567"), "09121234567");
    assert.equal(completeMobile("0912"), null);
  });
});
