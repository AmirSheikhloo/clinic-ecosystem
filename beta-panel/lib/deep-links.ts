/** Accept only canonical UUID query values for soft-nav deep links. */
export function parseUuidQueryParam(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function appointmentsOpenHref(args: {
  dateYmd: string;
  appointmentId: string;
  view?: "list" | "day" | "week" | "month";
}): string {
  const view = args.view ?? "list";
  const open = encodeURIComponent(args.appointmentId);
  return `/appointments?view=${view}&date=${encodeURIComponent(args.dateYmd)}&open=${open}`;
}

export function financePatientHref(patientId: string): string {
  return `/finance?patient=${encodeURIComponent(patientId)}`;
}

export function appointmentsPatientListHref(patientId: string): string {
  return `/appointments?view=list&patient=${encodeURIComponent(patientId)}`;
}
