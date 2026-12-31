"use client";

import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { formatTehran, tehranYmdOf } from "@/lib/client";
import type { BookedSummary } from "./useDeskBookingState";

type Props = {
  message: string;
  booking: BookedSummary;
  onNext: () => void;
  onDismiss?: () => void;
  onContinueToCashier?: () => void;
  showPatientProfile?: boolean;
};

/** Success summary shown after a booking; it keeps the form intact so a repeat submit replays safely. */
export function BookingConfirmation({ message, booking, onNext, onDismiss, onContinueToCashier, showPatientProfile }: Props) {
  const trackingCode = message.match(/کد پیگیری: ([0-9a-f-]{36})/i)?.[1] ?? booking.appointmentId;
  return (
    <section className="booking-confirm" role="status" data-testid="desk-status" aria-label="نتیجهٔ ثبت نوبت">
      <div className="flex items-start gap-2">
        {onDismiss && <Button variant="ghost" icon="close" aria-label="بستن پیام" onClick={onDismiss}/>}
        <Icon name="success" className="mt-1" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">
            {booking.lines && booking.lines.length > 1
              ? `گروه پذیرش ثبت شد · ${booking.lines.length} نوبت`
              : booking.overlapAcknowledged ? "نوبت با تأیید تداخل ثبت شد" : "نوبت ثبت شد"}
            {booking.replayed ? " (بازیابی تکرار)" : ""}
          </p>
          <p className="ds-hint">هنوز فاکتوری صادر نشده است.</p>
          <p className="text-sm tabular-nums">
            {booking.patientName}
            {booking.serviceName ? ` — ${booking.serviceName}` : ""} — {formatTehran(booking.startIso)}
          </p>
          <p className="sr-only">
            کد پیگیری: <span className="tabular-nums" dir="ltr">{trackingCode}</span>
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {onContinueToCashier ? (
          <Button icon="wallet" onClick={onContinueToCashier} data-testid="desk-continue-cashier">
            صدور فاکتور
          </Button>
        ) : null}
        <Button icon="user" onClick={onNext} data-testid="desk-next-patient">
          بیمار بعدی
        </Button>
        <details className="booking-actions"><summary data-testid="booking-links">جزئیات نوبت</summary>
        <Link target="_blank" rel="noopener"
          href={`/appointments?from=desk&view=list&date=${tehranYmdOf(booking.startIso)}&open=${encodeURIComponent(booking.appointmentId)}`}
          className="ds-btn ds-btn-ghost"
          data-testid="desk-open-list"
        >
          مشاهده در فهرست نوبت‌ها
        </Link>
        <Link target="_blank" rel="noopener" href={`/appointments?from=desk&date=${tehranYmdOf(booking.startIso)}`} className="ds-btn ds-btn-ghost" data-testid="desk-open-calendar">
          مشاهده در تقویم
        </Link>
        {showPatientProfile ? <Link target="_blank" rel="noopener" href={`/patients/${booking.patientId}?from=desk`} className="ds-btn ds-btn-ghost">
          پروندهٔ بیمار
        </Link> : null}
        </details>
      </div>
    </section>
  );
}
