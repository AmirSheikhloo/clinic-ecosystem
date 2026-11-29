import type { DraftServiceLine } from "./types";

/** Summary of the last successful booking that can bind cashier lines to appointments. */
export type BookingLineBind = {
  appointmentId: string;
  lines?: Array<{ clientLineId: string; serviceId: string; appointmentId: string }>;
};

/**
 * Prefer an explicit line match (service or client key), then a single-line booking,
 * then the booking's primary appointment id. Returns null when no safe bind exists.
 */
export function appointmentIdForLine(
  line: DraftServiceLine,
  lastBooking: BookingLineBind | null | undefined,
): string | null {
  if (!lastBooking) return null;
  const fromLines = lastBooking.lines?.find(
    (item) => item.serviceId === line.serviceId || item.clientLineId === line.key,
  );
  if (fromLines) return fromLines.appointmentId;
  if (lastBooking.lines?.length === 1) return lastBooking.lines[0].appointmentId;
  if (!lastBooking.lines?.length) return lastBooking.appointmentId;
  return null;
}
