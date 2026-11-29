import type { DraftServiceLine } from "./types";

/** Summary of the last successful booking that can bind cashier lines to appointments. */
export type BookingLineBind = {
  appointmentId: string;
  lines?: Array<{ clientLineId: string; serviceId: string; appointmentId: string }>;
};

/**
 * Prefer an explicit line match (client key, then service). A single-line booking may
 * bind that appointment. Never blanket-apply a bare appointmentId to unrelated lines.
 */
export function appointmentIdForLine(
  line: DraftServiceLine,
  lastBooking: BookingLineBind | null | undefined,
): string | null {
  if (line.appointmentId) return line.appointmentId;
  if (!lastBooking) return null;
  const booked = lastBooking.lines ?? [];
  const byClient = booked.find((item) => item.clientLineId === line.key);
  if (byClient) return byClient.appointmentId;
  const byService = booked.find((item) => item.serviceId === line.serviceId);
  if (byService) return byService.appointmentId;
  if (booked.length === 1) return booked[0].appointmentId;
  return null;
}
