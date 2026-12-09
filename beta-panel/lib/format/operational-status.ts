/** Reception-facing operational presentation — maps domain status → PO-approved labels. */

export type OpsPresentation =
  | "waiting"
  | "completed"
  | "needs_status"
  | "cancelled"
  | "not_performed";

export type OpsTone = "waiting" | "completed" | "needs" | "cancelled" | "not_performed";

const LABEL: Record<OpsPresentation, string> = {
  waiting: "در انتظار",
  completed: "انجام‌شده",
  needs_status: "نیازمند تعیین وضعیت",
  cancelled: "لغوشده",
  not_performed: "انجام‌نشده",
};

/**
 * Presentation mapping preserves underlying domain facts.
 * CONFIRMED/SCHEDULED/IN_PROGRESS/CHECKED_IN before due → waiting or needs_status.
 * NO_SHOW → not_performed (distinct from cancellation).
 */
export function operationalPresentation(
  status: string,
  opts: { needsStatus?: boolean } = {},
): OpsPresentation {
  if (status === "CANCELLED") return "cancelled";
  if (status === "COMPLETED") return "completed";
  if (status === "NO_SHOW") return "not_performed";
  if (opts.needsStatus) return "needs_status";
  return "waiting";
}

/** Same due-state rule for the dashboard row and appointment drawer. Scheduled times are not observed service times. */
export function needsOperationalStatus(status: string, scheduledEnd: string, now: number): boolean {
  return (status === "CONFIRMED" || status === "CHECKED_IN") && now > 0 && Date.parse(scheduledEnd) <= now;
}

export function operationalStatusLabel(presentation: OpsPresentation): string {
  return LABEL[presentation];
}

export function operationalStatusTone(presentation: OpsPresentation): OpsTone {
  if (presentation === "needs_status") return "needs";
  return presentation;
}

export const METRIC_FILTER_LABELS: Record<string, string> = {
  today: "نوبت‌های امروز",
  upcoming: "نوبت‌های پیش رو",
  needs_status: "نیازمند تعیین وضعیت",
  cancelled: "نوبت‌های لغوشده",
  online: "رزروهای آنلاین",
};

export function financialStatusFa(code: string | null | undefined): string {
  if (!code) return "وضعیت مالی نامشخص";
  const map: Record<string, string> = {
    PAID: "پرداخت‌شده",
    UNPAID: "پرداخت‌نشده",
    PARTIAL: "پرداخت ناقص",
    ZERO_PAYABLE: "بدون هزینه",
    NO_PAYMENT: "بدون پرداخت",
    NO_INVOICE: "هنوز صورتحساب ندارد",
    FINANCE_REVIEW: "نیازمند رسیدگی مالی",
    PACKAGE_COVERED: "ثبت در بسته درمان",
    INVOICE_REQUIRED: "مبلغ توافق‌شده",
    DRAFT: "پیش‌نویس",
    FULL_REFUND: "بازپرداخت کامل",
    PARTIAL_REFUND: "بازپرداخت جزئی",
    REFUND_PENDING: "نیازمند بازپرداخت",
    UNKNOWN: "وضعیت مالی نامشخص",
    NONE: "وضعیت مالی نامشخص",
  };
  return map[code] ?? (code.match(/^[A-Z_]+$/) ? "وضعیت مالی نامشخص" : code);
}

/** Invoice lifecycle codes shown in the finance drawer — never raw English enums. */
export function invoiceLifecycleFa(code: string | null | undefined): string {
  if (!code) return "نامشخص";
  const map: Record<string, string> = {
    DRAFT: "پیش‌نویس",
    POSTED: "ثبت‌شده",
    VOID: "باطل‌شده",
    VOIDED: "باطل‌شده",
    CANCELLED: "لغوشده",
  };
  return map[code] ?? (code.match(/^[A-Z_]+$/) ? "نامشخص" : code);
}

/** Payment method codes — never show CASH/POS raw to users. */
export function paymentMethodFa(code: string | null | undefined): string {
  if (!code) return "نامشخص";
  const map: Record<string, string> = {
    CASH: "نقدی",
    POS: "کارت‌خوان",
    CARD_TO_CARD: "کارت‌به‌کارت",
    MANUAL_CARD_TRANSFER: "کارت‌به‌کارت (ثبت دستی)",
    MIXED: "پرداخت ترکیبی",
    NONE: "بدون دریافت",
  };
  return map[code] ?? (code.match(/^[A-Z_]+$/) ? "نامشخص" : code);
}

export function identityTypeFa(code: string | null | undefined): string {
  if (!code) return "نامشخص";
  const map: Record<string, string> = {
    IR_NATIONAL_ID: "کد ملی",
    FOREIGN_FIDA_CODE: "کد فیدا",
    FOREIGN_PASSPORT: "گذرنامه",
    EXCEPTION: "استثنا",
  };
  return map[code] ?? (code.match(/^[A-Z_]+$/) ? "نامشخص" : code);
}

export function inventoryLotStatusFa(code: string | null | undefined): string {
  if (!code) return "نامشخص";
  const map: Record<string, string> = {
    AVAILABLE: "موجود",
    QUARANTINED: "قرنطینه",
    QUARANTINE: "قرنطینه",
    RECALLED: "فراخوان‌شده",
    WRITTEN_OFF: "اسقاط",
    EXPIRED: "منقضی",
    RESERVED: "رزرو",
  };
  return map[code] ?? (code.match(/^[A-Z_]+$/) ? "نامشخص" : code);
}
