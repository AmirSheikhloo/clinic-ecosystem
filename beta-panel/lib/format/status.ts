/** Persian labels for known appointment statuses — display only. */

const STATUS_FA: Record<string, string> = {
  SCHEDULED: "زمان‌بندی‌شده",
  CONFIRMED: "تأییدشده",
  CHECKED_IN: "نیازمند تعیین وضعیت",
  IN_PROGRESS: "در حال انجام",
  COMPLETED: "انجام‌شده",
  CANCELLED: "لغوشده",
  NO_SHOW: "عدم حضور",
  HELD: "رزرو موقت",
  PENDING_PAYMENT_HOLD: "در انتظار پرداخت",
  EXPIRED_HOLD: "رزرو منقضی‌شده",
};

export function appointmentStatusLabel(status: string): string {
  return STATUS_FA[status] ?? "نامشخص";
}

export type StatusTone = "neutral" | "ok" | "warn" | "danger" | "info";

const STATUS_TONE: Record<string, StatusTone> = {
  SCHEDULED: "info",
  CONFIRMED: "ok",
  CHECKED_IN: "warn",
  IN_PROGRESS: "info",
  COMPLETED: "neutral",
  CANCELLED: "danger",
  NO_SHOW: "warn",
  HELD: "warn",
  PENDING_PAYMENT_HOLD: "warn",
  EXPIRED_HOLD: "neutral",
};

export function appointmentStatusTone(status: string): StatusTone {
  return STATUS_TONE[status] ?? "neutral";
}

export function bookingChannelLabel(channel: string): string {
  if (channel === "MANUAL" || channel === "MANUAL_STAFF") return "ثبت دستی";
  if (channel === "ONLINE_WEB") return "آنلاین (سایت)";
  if (channel === "ONLINE_BOT") return "آنلاین (ربات)";
  return "آنلاین";
}

export function capacityPoolLabel(pool: string): string {
  return pool === "MANUAL" ? "ظرفیت دستی" : "ظرفیت آنلاین";
}

const WAITLIST_STATUS_FA: Record<string, string> = {
  OPEN: "باز",
  CONTACTED: "تماس گرفته‌شده",
  CANCELLED: "لغوشده",
  EXPIRED: "منقضی",
  CONVERTED: "تبدیل‌شده به نوبت",
};

export function waitlistStatusLabel(status: string): string {
  return WAITLIST_STATUS_FA[status] ?? "نامشخص";
}

export function waitlistStatusTone(status: string): StatusTone {
  if (status === "OPEN") return "info";
  if (status === "CONTACTED") return "ok";
  if (status === "CANCELLED" || status === "EXPIRED") return "danger";
  if (status === "CONVERTED") return "neutral";
  return "neutral";
}
