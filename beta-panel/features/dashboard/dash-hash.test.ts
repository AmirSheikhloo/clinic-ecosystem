import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { onlineBookingDashboardHref, parseDashboardHash } from "./dash-hash";

describe("parseDashboardHash", () => {
  it("reads filter and open uuid from hash query", () => {
    const id = "01a2256b-5770-7509-ab97-bb5dfa8634bd";
    assert.deepEqual(parseDashboardHash(`#dash-online?open=${id}`), {
      filter: "online",
      openId: id,
    });
  });

  it("ignores non-uuid open values", () => {
    assert.deepEqual(parseDashboardHash("#dash-online?open=not-a-uuid"), {
      filter: "online",
      openId: null,
    });
  });

  it("defaults missing dash hash to today", () => {
    assert.deepEqual(parseDashboardHash(""), { filter: "today", openId: null });
    assert.deepEqual(parseDashboardHash("#other"), { filter: "today", openId: null });
  });
});

describe("onlineBookingDashboardHref", () => {
  it("embeds appointment id when valid", () => {
    const id = "01a2256b-5770-7509-ab97-bb5dfa8634bd";
    assert.equal(onlineBookingDashboardHref(id), `/dashboard#dash-online?open=${id}`);
  });

  it("falls back to online filter only", () => {
    assert.equal(onlineBookingDashboardHref(null), "/dashboard#dash-online");
    assert.equal(onlineBookingDashboardHref("bad"), "/dashboard#dash-online");
  });
});
