/** Client-side list filters for appointment management (page-local only). */

export const BOOKING_CHANNEL_FILTERS = ["MANUAL_STAFF", "ONLINE_WEB", "ONLINE_BOT"] as const;
export const CAPACITY_POOL_FILTERS = ["MANUAL", "ONLINE"] as const;

/** Ordinary lifecycle terminals — no bulk/list status mutations. */
export const TERMINAL_APPOINTMENT_STATUSES = ["COMPLETED", "CANCELLED", "NO_SHOW", "EXPIRED_HOLD"] as const;

export function isTerminalAppointmentStatus(status: string): boolean {
  return (TERMINAL_APPOINTMENT_STATUSES as readonly string[]).includes(status);
}

export type ListChannelFields = {
  booking_channel?: string | null;
  capacity_pool?: string | null;
};

/**
 * Filter loaded management-list rows by channel/pool.
 * Management GET has no booking_channel/capacity_pool query params — callers must
 * only apply this to the current page payload (pagination totals stay unscoped).
 */
export function filterAppointmentsByChannelFields<T extends ListChannelFields>(
  items: T[],
  opts: { bookingChannel?: string; capacityPool?: string },
): T[] {
  const channel = opts.bookingChannel?.trim() ?? "";
  const pool = opts.capacityPool?.trim() ?? "";
  if (!channel && !pool) return items;
  return items.filter((row) => {
    if (channel && row.booking_channel !== channel) return false;
    if (pool && row.capacity_pool !== pool) return false;
    return true;
  });
}
