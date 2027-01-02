import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  filterAppointmentsByChannelFields,
  isTerminalAppointmentStatus,
} from "./list-filters";

describe("filterAppointmentsByChannelFields", () => {
  const rows = [
    { id: "1", booking_channel: "MANUAL_STAFF", capacity_pool: "MANUAL" },
    { id: "2", booking_channel: "ONLINE_WEB", capacity_pool: "ONLINE" },
    { id: "3", booking_channel: "ONLINE_BOT", capacity_pool: "ONLINE" },
  ];

  it("returns all rows when filters are empty", () => {
    assert.equal(filterAppointmentsByChannelFields(rows, {}).length, 3);
  });

  it("filters by booking_channel on the loaded page", () => {
    const onlyWeb = filterAppointmentsByChannelFields(rows, { bookingChannel: "ONLINE_WEB" });
    assert.deepEqual(
      onlyWeb.map((r) => r.id),
      ["2"],
    );
  });

  it("filters by capacity_pool on the loaded page", () => {
    const manual = filterAppointmentsByChannelFields(rows, { capacityPool: "MANUAL" });
    assert.deepEqual(
      manual.map((r) => r.id),
      ["1"],
    );
  });

  it("applies both channel and pool together", () => {
    const both = filterAppointmentsByChannelFields(rows, {
      bookingChannel: "ONLINE_BOT",
      capacityPool: "ONLINE",
    });
    assert.deepEqual(
      both.map((r) => r.id),
      ["3"],
    );
  });
});

describe("isTerminalAppointmentStatus", () => {
  it("marks ordinary terminal outcomes", () => {
    assert.equal(isTerminalAppointmentStatus("COMPLETED"), true);
    assert.equal(isTerminalAppointmentStatus("CANCELLED"), true);
    assert.equal(isTerminalAppointmentStatus("NO_SHOW"), true);
    assert.equal(isTerminalAppointmentStatus("EXPIRED_HOLD"), true);
  });

  it("leaves active statuses mutable", () => {
    assert.equal(isTerminalAppointmentStatus("CONFIRMED"), false);
    assert.equal(isTerminalAppointmentStatus("CHECKED_IN"), false);
  });
});
