import assert from "node:assert/strict";
import { test } from "node:test";
import { financePeriodBounds } from "./finance-period";

test("finance report uses inclusive Tehran days and exclusive end", () => {
  const today = "2026-12-01";
  assert.deepEqual(financePeriodBounds(today,1,today),{firstDay:today,start:"2026-11-30T20:30:00.000Z",end:"2026-12-01T20:30:00.000Z"});
  assert.deepEqual(financePeriodBounds(today,7,today),{firstDay:"2026-11-25",start:"2026-11-24T20:30:00.000Z",end:"2026-12-01T20:30:00.000Z"});
  assert.equal(financePeriodBounds(today,30,today)?.firstDay,"2026-11-02");
});
test("finance report rejects invalid and future civil dates", () => {
  for (const date of ["","2026-02-30","2026-12-02","1405/09/01"]) assert.equal(financePeriodBounds(date,1,"2026-12-01"),null);
});
