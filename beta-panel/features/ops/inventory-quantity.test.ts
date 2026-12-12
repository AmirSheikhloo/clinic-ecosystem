import assert from "node:assert/strict";
import { test } from "node:test";
import { formatStockQuantity, parseStockQuantity, parseStockThreshold } from "./inventory-quantity";
test("stock quantities retain canonical integer scale", () => {
  assert.equal(parseStockQuantity("1.25",2),125);
  assert.equal(parseStockQuantity("۱٫۲۵",2),125);
  assert.equal(parseStockQuantity("1",0),1);
  assert.equal(formatStockQuantity("123456",2),"1,234.56");
  assert.equal(formatStockQuantity("5",3),"0.005");
  assert.equal(formatStockQuantity("100",2),"1");
});
test("stock quantities reject precision loss, nonpositive and unsafe values", () => {
  for (const raw of ["","0","-1","1.001","1e3","1,000","9007199254740992"]) assert.equal(parseStockQuantity(raw,2),null);
  assert.equal(parseStockQuantity("1.0",0),null);
  assert.equal(parseStockQuantity("1",7),null);
  assert.equal(formatStockQuantity("invalid",2),"—");
});

test("low-stock threshold supports zero at the same scale as stock", () => {
  assert.equal(parseStockThreshold("۰٫۰۰", 2), 0);
  assert.equal(parseStockThreshold("0.001", 2), null);
  assert.equal(parseStockThreshold("0.0", 0), null);
  assert.equal(parseStockThreshold("0", 7), null);
  assert.equal(parseStockThreshold("۲٫۵", 2), 250);
});
