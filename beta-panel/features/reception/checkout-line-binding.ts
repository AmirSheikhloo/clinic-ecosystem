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

/** A booked form may remain visible for idempotent replay; it is not a pending charge. */
export function unsubmittedDeskDraft(draft: DraftServiceLine | null, lines: DraftServiceLine[]): DraftServiceLine | null {
  if (!draft) return null;
  const alreadyBooked = lines.some(line => Boolean(line.appointmentId) &&
    line.serviceId === draft.serviceId && (line.departmentId || "") === (draft.departmentId || "") &&
    line.localStart === draft.localStart && line.durationMinutes === draft.durationMinutes &&
    line.resourceIds.length === draft.resourceIds.length &&
    [...line.resourceIds].sort().every((id, index) => id === [...draft.resourceIds].sort()[index]));
  return alreadyBooked ? null : draft;
}
