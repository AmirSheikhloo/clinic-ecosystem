export type AuditEntry = {
  id: string;
  actor_type: string;
  actor_id: string | null;
  actor_login: string | null;
  operation: string;
  target_type: string;
  target_id: string | null;
  details: Record<string, unknown>;
  created_at_utc: string;
};

export const AUDIT_PAGE_SIZE = 25;

const OPERATION_LABELS: Record<string, string> = {
  "patient.registered": "ثبت بیمار",
  "patient.updated": "ویرایش بیمار",
  "patient.activated": "فعال‌سازی بیمار",
  "patient.deactivated": "غیرفعال‌سازی بیمار",
  "appointment.checked_in": "ثبت حضور",
  "appointment.rescheduled": "جابه‌جایی نوبت",
  "appointment.cancelled": "لغو نوبت",
  "appointment.completed": "اتمام نوبت",
  "appointment.no_show": "ثبت عدم حضور",
  "appointment.status_corrected": "اصلاح وضعیت نوبت",
  "appointment.historical_entry": "ثبت تاریخی نوبت",
  "appointment.demo_confirmed": "نوبت نمونه — تأییدشده",
  "appointment.demo_checked_in": "نوبت نمونه — حضور",
  "appointment.demo_completed": "نوبت نمونه — اتمام",
  "appointment.demo_cancelled": "نوبت نمونه — لغو",
  "appointment.demo_no_show": "نوبت نمونه — عدم حضور",
  ALLOW_MANUAL_OVERBOOKING: "تأیید هم‌پوشانی دستی",
  "staff.created": "ثبت کارمند",
  "staff.updated": "ویرایش کارمند",
  "staff.activated": "فعال‌سازی کارمند",
  "staff.deactivated": "غیرفعال‌سازی کارمند",
  "account.provisioned": "ایجاد حساب ورود",
  "demo.seed_marker": "نشانگر دادهٔ نمونه",
  "finance.print_job_recorded": "ثبت کار چاپ رسید",
  "finance.invoice_drafted": "پیش‌نویس صورتحساب",
  "finance.invoice_posted": "ثبت صورتحساب",
  "finance.receipt_recorded": "ثبت رسید دریافت",
  "finance.refund_recorded": "ثبت استرداد",
  "finance.adjustment_recorded": "ثبت تعدیل مالی",
  "finance.desk_checkout": "تسویه صندوق پذیرش",
  "waitlist.entry_created": "ثبت لیست انتظار",
  "waitlist.entry_updated": "ویرایش لیست انتظار",
  "waitlist.entry_cancelled": "لغو لیست انتظار",
  "waitlist.created": "ثبت لیست انتظار",
  "waitlist.updated": "ویرایش لیست انتظار",
  "finance.discount_applied": "اعمال تخفیف",
  "patient.note_created": "ثبت یادداشت بیمار",
  "ops.department_created": "ایجاد بخش",
  "ops.eligibility_upserted": "به‌روزرسانی صلاحیت",
  "ops.online_closure_set": "بستن ظرفیت آنلاین",
  "ops.inventory_returned": "بازگشت موجودی",
  "ops.inventory_written_off": "اسقاط موجودی",
  "ops.inventory_quarantined": "قرنطینه موجودی",
};

const TARGET_LABELS: Record<string, string> = {
  appointment: "نوبت",
  patient: "بیمار",
  patient_profile: "بیمار",
  staff: "کارمند",
  account: "حساب",
  service: "خدمت",
  resource: "منبع",
  role: "نقش",
  demo_dataset: "دادهٔ نمونه",
  waitlist_entry: "لیست انتظار",
  department: "بخش",
  invoice: "صورتحساب",
  thermal_print_job: "کار چاپ",
  receipt: "رسید",
  refund: "استرداد",
  payment_receipt: "رسید پرداخت",
  payment_refund: "استرداد پرداخت",
  financial_adjustment: "تعدیل مالی",
};

const ACTOR_TYPE_LABELS: Record<string, string> = {
  USER: "کاربر",
  USER_ACCOUNT: "کاربر",
  SYSTEM: "سامانه",
  SERVICE: "سرویس",
  DEMO: "دادهٔ نمونه",
};

export function operationLabel(code: string): string {
  return OPERATION_LABELS[code] ?? "عملیات نامشخص";
}

export function targetTypeLabel(code: string): string {
  return TARGET_LABELS[code] ?? "هدف نامشخص";
}

export function actorTypeLabel(code: string | null | undefined): string {
  if (!code) return "نامشخص";
  return ACTOR_TYPE_LABELS[code] ?? (code.match(/^[A-Z_]+$/) ? "نامشخص" : code);
}
