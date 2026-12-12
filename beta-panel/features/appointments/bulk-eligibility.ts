import { isTerminalAppointmentStatus } from "./list-filters";
import type { CalendarItem } from "./types";

export type BulkLifecycleAction = "complete" | "no-show" | "cancel";

/**
 * Mirror appointment_admin can_* gates for bulk list ops:
 * MANUAL booking + status eligibility; skip terminals.
 */
export function isEligibleForBulkAction(action: BulkLifecycleAction, row: CalendarItem): boolean {
  if (isTerminalAppointmentStatus(row.status)) return false;
  const manual = row.booking_channel === "MANUAL_STAFF" || row.capacity_pool === "MANUAL";
  if (!manual) return false;
  if (action === "complete") return ["CONFIRMED", "CHECKED_IN"].includes(row.status);
  if (action === "no-show") return row.status === "CONFIRMED";
  return row.status === "CONFIRMED" || row.status === "CHECKED_IN";
}
