"use client";

import { Alert } from "@/components/feedback/Alert";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { formatTehran, type OverlapConflict } from "@/lib/client";
import { bookingChannelLabel } from "@/lib/format/status";

type Props = {
  conflicts: OverlapConflict[];
  submitting: boolean;
  onConfirm: () => void;
  onDismiss: () => void;
  confirmLabel?: string;
  /** When confirming a multi-service group, names the draft line that owns these conflicts. */
  lineLabel?: string;
};

export function OverlapDialog({
  conflicts,
  submitting,
  onConfirm,
  onDismiss,
  confirmLabel = "تأیید تداخل و ثبت نوبت",
  lineLabel,
}: Props) {
  return (
    <Dialog
      open
      title="تداخل با نوبت‌های موجود"
      description={
        lineLabel
          ? `خدمت «${lineLabel}» با نوبت‌های زیر هم‌پوشانی دارد.`
          : "زمان یا منبع انتخاب‌شده با نوبت‌های زیر هم‌پوشانی دارد."
      }
      onClose={onDismiss}
      testId="overlap-dialog"
      footer={
        <>
          <Button variant="ghost" disabled={submitting} onClick={onDismiss}>
            انصراف
          </Button>
          <Button loading={submitting} onClick={onConfirm} data-testid="overlap-confirm">
            {submitting ? "در حال تأیید…" : confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {lineLabel ? (
          <p className="text-sm text-[var(--ds-text-muted)]" data-testid="overlap-line-label">
            تداخل مربوط به ردیف: {lineLabel}
          </p>
        ) : null}
        <Alert tone="warn">
          ادامه فقط با تأیید آگاهانه شما و داشتن مجوز «تأیید تداخل نوبت دستی» ممکن است. در غیر این صورت انصراف دهید و زمان یا منبع دیگری انتخاب کنید.
        </Alert>
        <ul className="space-y-2 text-sm" role="list" aria-label="نوبت‌های هم‌پوشان">
          {conflicts.map((conflict) => {
            const patient =
              conflict.display_safe_patient_name !== undefined
                ? conflict.display_safe_patient_name || "—"
                : null;
            const when = conflict.scheduled_start_at_utc
              ? formatTehran(conflict.scheduled_start_at_utc)
              : null;
            const channel = conflict.booking_channel
              ? bookingChannelLabel(conflict.booking_channel)
              : null;
            const summary = [patient && `بیمار ${patient}`, when && `زمان ${when}`, channel && `نوع ثبت ${channel}`]
              .filter(Boolean)
              .join("، ");
            return (
              <li
                key={conflict.appointment_id}
                className="rounded-[var(--ds-radius-md)] border border-[var(--ds-warning)] bg-[color-mix(in_srgb,var(--ds-warning)_10%,var(--ds-surface))] px-3 py-2"
                data-testid="overlap-conflict"
                aria-label={summary || "نوبت ثبت‌شدهٔ دیگر"}
              >
                {patient !== null ? <div className="font-medium">بیمار: {patient}</div> : null}
                {when ? <div className="tabular-nums">زمان: {when}</div> : null}
                {channel ? <div>نوع ثبت: {channel}</div> : null}
                {patient === null && !when ? <div>نوبت ثبت‌شدهٔ دیگر</div> : null}
              </li>
            );
          })}
        </ul>
      </div>
    </Dialog>
  );
}
