import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildDashboardHash, onlineBookingDashboardHref, parseDashboardHash } from "./dash-hash";

describe("parseDashboardHash", () => {
  it("reads filter and open uuid from hash query", () => {
    const id = "01a2256b-5770-7509-ab97-bb5dfa8634bd";
    assert.deepEqual(parseDashboardHash(`#dash-online?open=${id}`), {
      filter: "online",
      openId: id,
      review: "unreviewed",
    });
  });

  it("reads review soft-nav for online filter", () => {
    assert.deepEqual(parseDashboardHash("#dash-online?review=reviewed"), {
      filter: "online",
      openId: null,
      review: "reviewed",
    });
  });

  it("ignores non-uuid open values", () => {
    assert.deepEqual(parseDashboardHash("#dash-online?open=not-a-uuid"), {
      filter: "online",
      openId: null,
      review: "unreviewed",
    });
  });

  it("defaults missing dash hash to today", () => {
    assert.deepEqual(parseDashboardHash(""), { filter: "today", openId: null, review: "all" });
    assert.deepEqual(parseDashboardHash("#other"), { filter: "today", openId: null, review: "all" });
  });
});

describe("buildDashboardHash", () => {
  it("embeds review for online filter", () => {
    assert.equal(buildDashboardHash("online", { review: "reviewed" }), "#dash-online?review=reviewed");
    assert.equal(buildDashboardHash("online", { review: "all" }), "#dash-online");
  });
});

describe("onlineBookingDashboardHref", () => {
  it("embeds appointment id when valid", () => {
    const id = "01a2256b-5770-7509-ab97-bb5dfa8634bd";
    assert.equal(
      onlineBookingDashboardHref(id),
      `/dashboard#dash-online?open=${id}&review=unreviewed`,
    );
  });

  it("falls back to online filter only", () => {
    assert.equal(onlineBookingDashboardHref(null), "/dashboard#dash-online?review=unreviewed");
    assert.equal(onlineBookingDashboardHref("bad"), "/dashboard#dash-online?review=unreviewed");
  });
});
