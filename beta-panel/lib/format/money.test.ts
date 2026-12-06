import assert from "node:assert/strict";
import { describe,it } from "node:test";
import { formatToman,parseTomanInput } from "./money";

describe("exact rial/toman presentation",()=>{
  it("preserves integer rial without rounding",()=>{
    assert.equal(formatToman(490000),"49,000");
    assert.equal(formatToman(490001),"49,000.1");
    assert.equal(formatToman(-1),"-0.1");
    assert.equal(formatToman(Number.MAX_SAFE_INTEGER),"900,719,925,474,099.1");
    assert.equal(formatToman("900719925474099311"),"90,071,992,547,409,931.1");
    assert.equal(formatToman(BigInt(-1)), "-0.1");
  });
  it("parses grouped Latin and Persian input exactly",()=>{
    assert.deepEqual(parseTomanInput("۴۹٬۰۰۰٫۱"),{irr:490001,text:"49,000.1"});
    assert.deepEqual(parseTomanInput("0."),{irr:0,text:"0."});
    assert.deepEqual(parseTomanInput("-0.1",-100),{irr:-1,text:"-0.1"});
  });
  it("clamps over-limit values and rejects invalid syntax",()=>{
    assert.deepEqual(parseTomanInput("200",0,1000),{irr:1000,text:"100"});
    assert.equal(parseTomanInput("1.11"),null);
    assert.equal(parseTomanInput("1e4"),null);
    assert.equal(parseTomanInput("-5"),null);
  });
});
