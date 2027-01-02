import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { countAdvFilters, EMPTY_ADV_FILTERS } from "./filter-types";

describe("dashboard filter helpers", () => {
  it("counts only non-empty advanced filters", () => {
    assert.equal(countAdvFilters(EMPTY_ADV_FILTERS), 0);
    assert.equal(countAdvFilters({ ...EMPTY_ADV_FILTERS, patientName: "سارا" }), 1);
    assert.equal(
      countAdvFilters({
        ...EMPTY_ADV_FILTERS,
        gender: "FEMALE",
        insurance: "TAMIN",
        channel: "ONLINE_WEB",
      }),
      3,
    );
  });
});
