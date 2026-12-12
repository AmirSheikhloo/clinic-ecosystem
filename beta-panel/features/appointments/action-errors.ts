import type { ApiFail } from "../../lib/api";

/** User-facing message for lifecycle failures, including precondition and retry cases. */
export function failureMessage(failure: Pick<ApiFail, "status" | "error" | "message">): string {
  if (failure.status === 412) return "این نوبت در این فاصله تغییر کرده است؛ جزئیات را دوباره بارگذاری کنید.";
  if (failure.status === 428) return "نسخهٔ نوبت مشخص نیست؛ جزئیات را دوباره بارگذاری کنید.";
  if (failure.status === 425) return "درخواست قبلی هنوز در حال پردازش است؛ چند لحظه بعد دوباره تلاش کنید.";
  if (failure.status === 0) return "ارتباط قطع شد؛ دوباره تلاش کنید — درخواست تکراری دوبار اعمال نمی‌شود.";
  if (failure.status === 403) return "برای این عملیات مجوز لازم را ندارید.";
  if (failure.error === "correction_waiting_past") return "بعد از رسیدن زمان نوبت، بازگردانی به در انتظار ممکن نیست.";
  if (failure.error === "no_show_before_start") return "قبل از رسیدن زمان نوبت، نتیجهٔ انجام‌نشده قابل ثبت نیست.";
  if (failure.error === "correction_linked_facts_require_review") return "اصلاح این نوبت به بررسی سوابق وابسته و مسیر اصلاح مصوب نیاز دارد.";
  if (failure.error === "working_hours_closed") return "زمان نوبت خارج از ساعات کاری کلینیک، بخش یا درمانگر است.";
  return failure.message;
}
