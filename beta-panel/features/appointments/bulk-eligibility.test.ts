import assert from "node:assert/strict";
import test from "node:test";
import { isEligibleForBulkAction } from "./bulk-eligibility.ts";
import type { CalendarItem } from "./types.ts";

function row(partial: Partial<CalendarItem>): CalendarItem {
  return {
    appointment_id: "a1",
    patient_profile_id: "p1",
    patient_first_name: "x",
    patient_last_name: "y",
    service_id: "s1",
    service_name: "svc",
    scheduled_start_at_utc: "2026-01-01T00:00:00Z",
    scheduled_end_at_utc: "2026-01-01T00:20:00Z",
    status: "CONFIRMED",
    booking_channel: "MANUAL_STAFF",
    capacity_pool: "MANUAL",
    resource_names: [],
    aggregate_version: 1,
    ...partial,
  };
}

test("bulk complete allows confirmed manual without attendance", () => {
  assert.equal(isEligibleForBulkAction("complete", row({ status: "CHECKED_IN" })), true);
  assert.equal(isEligibleForBulkAction("complete", row({ status: "CONFIRMED" })), true);
  assert.equal(
    isEligibleForBulkAction("complete", row({ status: "CHECKED_IN", booking_channel: "ONLINE_WEB", capacity_pool: "ONLINE" })),
    false,
  );
});

test("bulk no-show requires CONFIRMED manual", () => {
  assert.equal(isEligibleForBulkAction("no-show", row({ status: "CONFIRMED" })), true);
  assert.equal(isEligibleForBulkAction("no-show", row({ status: "CHECKED_IN" })), false);
});

test("bulk cancel allows CONFIRMED or CHECKED_IN manual; skips terminal", () => {
  assert.equal(isEligibleForBulkAction("cancel", row({ status: "CONFIRMED" })), true);
  assert.equal(isEligibleForBulkAction("cancel", row({ status: "CHECKED_IN" })), true);
  assert.equal(isEligibleForBulkAction("cancel", row({ status: "COMPLETED" })), false);
  assert.equal(isEligibleForBulkAction("cancel", row({ status: "CANCELLED" })), false);
});
