import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  bookingChannelLabel,
  capacityPoolLabel,
  waitlistStatusLabel,
  waitlistStatusTone,
} from "./status";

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

describe("bookingChannelLabel / capacityPoolLabel", () => {
  it("localizes booking channels for list filters", () => {
    assert.equal(bookingChannelLabel("MANUAL_STAFF"), "ثبت دستی");
    assert.equal(bookingChannelLabel("ONLINE_WEB"), "آنلاین (سایت)");
    assert.equal(bookingChannelLabel("ONLINE_BOT"), "آنلاین (ربات)");
  });

  it("localizes capacity pools", () => {
    assert.equal(capacityPoolLabel("MANUAL"), "ظرفیت دستی");
    assert.equal(capacityPoolLabel("ONLINE"), "ظرفیت آنلاین");
  });
});
