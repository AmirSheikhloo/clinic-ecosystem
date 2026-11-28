import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { waitlistStatusLabel, waitlistStatusTone } from "./status";

describe("waitlistStatusLabel", () => {
  it("localizes known waitlist statuses without exposing raw OPEN", () => {
    assert.equal(waitlistStatusLabel("OPEN"), "باز");
    assert.equal(waitlistStatusLabel("CONTACTED"), "تماس گرفته‌شده");
    assert.equal(waitlistStatusLabel("CANCELLED"), "لغوشده");
    assert.notEqual(waitlistStatusLabel("OPEN"), "OPEN");
  });

  it("maps tones for operational badges", () => {
    assert.equal(waitlistStatusTone("OPEN"), "info");
    assert.equal(waitlistStatusTone("CONTACTED"), "ok");
    assert.equal(waitlistStatusTone("CANCELLED"), "danger");
  });
});
