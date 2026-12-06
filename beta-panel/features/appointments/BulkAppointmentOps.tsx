"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { useToast } from "@/components/feedback/Toast";
import { SelectField } from "@/components/forms/SelectField";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { CANCEL_REASONS } from "@/features/finance/finance-reasons";
import { apiJson } from "@/lib/api";
import { P } from "@/lib/permissions";
import { useSession } from "@/components/session/SessionProvider";
import { isEligibleForBulkAction } from "./bulk-eligibility";
import { isTerminalAppointmentStatus } from "./list-filters";
import type { CalendarItem } from "./types";

type Props = {
  items: CalendarItem[];
  selectedIds: string[];
  onSelectionChange: (ids: string[]) => void;
  onChanged: () => void;
};

type BulkAction = "complete" | "no-show" | "cancel";

/**
 * Bulk completion / no-show / cancel for list management (APPT-01 extension).
 * Ordinary single completion remains on the details dialog — this is additive.
 * Does not fabricate arrival times. Terminal rows are skipped (no ordinary
 * status-changing actions once COMPLETED / CANCELLED / NO_SHOW / EXPIRED_HOLD).
 */
export function BulkAppointmentOps({ items, selectedIds, onSelectionChange, onChanged }: Props) {
  const { can } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState<BulkAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelReasonCode, setCancelReasonCode] = useState(CANCEL_REASONS[0]?.code ?? "PATIENT_REQUEST");

  const selected = items.filter(
    (i) => selectedIds.includes(i.appointment_id) && !isTerminalAppointmentStatus(i.status),
  );
  const canComplete = can(P.appointmentsComplete);
  const canNoShow = can(P.appointmentsMarkNoShow);
  const canCancel = can(P.appointmentsCancel);
  const completeEligible = selected.filter((row) => isEligibleForBulkAction("complete", row));
  const noShowEligible = selected.filter((row) => isEligibleForBulkAction("no-show", row));
  const cancelEligible = selected.filter((row) => isEligibleForBulkAction("cancel", row));

  async function run(action: BulkAction) {
    const targets = selected.filter((row) => isEligibleForBulkAction(action, row));
    if (!targets.length || busy) {
      if (selected.length && !targets.length) {
        setError("هیچ نوبت واجد شرایطی برای این عملیات گروهی انتخاب نشده است");
      }
      return;
    }
    setBusy(action);
    setError(null);
    let ok = 0;
    let fail = 0;
    for (const row of targets) {
      const path =
        action === "complete"
          ? `/api/v1/appointments/${row.appointment_id}/complete`
          : action === "no-show"
            ? `/api/v1/appointments/${row.appointment_id}/no-show`
            : `/api/v1/appointments/${row.appointment_id}/cancel`;
      const result = await apiJson(path, {
        method: "POST",
        version: row.aggregate_version,
        body:
          action === "cancel"
            ? {
                reason_code: cancelReasonCode,
                reason: CANCEL_REASONS.find((r) => r.code === cancelReasonCode)?.labelFa ?? cancelReasonCode,
              }
            : undefined,
        idempotencyKey: `bulk-${action}-${row.appointment_id}-${row.aggregate_version}`,
        fallbackMessage: "عملیات گروهی ناموفق بود",
      });
      if (result.ok) ok += 1;
      else fail += 1;
    }
    setBusy(null);
    onSelectionChange([]);
    onChanged();
    if (fail === 0) toast.success(`${ok} نوبت با موفقیت به‌روز شد`);
    else setError(`${ok} موفق · ${fail} ناموفق`);
  }

  if (!canComplete && !canNoShow && !canCancel) return null;

  return (
    <section
      className="ds-card flex flex-wrap items-end gap-3 p-3"
      aria-label="عملیات گروهی نوبت‌ها"
      data-testid="bulk-appointment-ops"
    >
      <p className="text-sm text-[var(--ds-text-muted)]">
        انتخاب‌شده: <span className="tabular-nums font-medium text-[var(--ds-text)]">{selectedIds.length}</span>
        {selectedIds.length > selected.length ? (
          <span className="ms-2 text-xs">(نوبت‌های نهایی‌شده در عملیات گروهی لحاظ نمی‌شوند)</span>
        ) : null}
        {selected.length > 0 ? (
          <span className="ms-2 text-xs tabular-nums" data-testid="bulk-eligibility-hint">
            واجد شرایط: تکمیل {completeEligible.length} · ثبت انجام‌نشدن {noShowEligible.length} · لغو{" "}
            {cancelEligible.length}
          </span>
        ) : null}
      </p>
      {canComplete ? (
        <Button
          size="sm"
          disabled={!completeEligible.length || !!busy}
          title={
            selected.length && !completeEligible.length
              ? "هیچ نوبت انتخاب‌شده‌ای برای تکمیل گروهی واجد شرایط نیست"
              : undefined
          }
          loading={busy === "complete"}
          onClick={() => void run("complete")}
          data-testid="bulk-complete"
        >
          تکمیل گروهی
        </Button>
      ) : null}
      {canNoShow ? (
        <Button
          size="sm"
          variant="danger"
          disabled={!noShowEligible.length || !!busy}
          title={
            selected.length && !noShowEligible.length
              ? "هیچ نوبت انتخاب‌شده‌ای برای ثبت انجام‌نشدن گروهی واجد شرایط نیست"
              : undefined
          }
          loading={busy === "no-show"}
          onClick={() => void run("no-show")}
          data-testid="bulk-no-show"
        >
          ثبت انجام‌نشدن گروهی
        </Button>
      ) : null}
      {canCancel ? (
        <Button
          size="sm"
          variant="danger"
          disabled={!cancelEligible.length || !!busy}
          title={
            selected.length && !cancelEligible.length
              ? "هیچ نوبت انتخاب‌شده‌ای برای لغو گروهی واجد شرایط نیست"
              : undefined
          }
          loading={busy === "cancel"}
          onClick={() => setConfirmCancel(true)}
          data-testid="bulk-cancel"
        >
          لغو گروهی
        </Button>
      ) : null}
      <ConfirmDialog
        open={confirmCancel}
        title="لغو گروهی نوبت‌ها"
        confirmLabel="تأیید لغو"
        tone="danger"
        busy={busy === "cancel"}
        testId="bulk-cancel-dialog"
        onCancel={() => setConfirmCancel(false)}
        onConfirm={() => {
          setConfirmCancel(false);
          void run("cancel");
        }}
      >
        <p className="text-sm">
          {cancelEligible.length} نوبت واجد شرایط لغو می‌شود
          {selected.length > cancelEligible.length
            ? ` (از ${selected.length} انتخاب‌شده؛ نوبت‌های آنلاین یا غیرواجد شرایط نادیده گرفته می‌شوند)`
            : ""}
          . این عمل برگشت‌پذیر نیست و از مسیر اصلاح وضعیت جدا است.
        </p>
        <SelectField
          label="دلیل لغو"
          value={cancelReasonCode}
          onChange={(e) => setCancelReasonCode(e.target.value)}
          data-testid="bulk-cancel-reason"
        >
          {CANCEL_REASONS.filter((r) => !r.requiresExplanation).map((r) => (
            <option key={r.code} value={r.code}>
              {r.labelFa}
            </option>
          ))}
        </SelectField>
      </ConfirmDialog>
      {error ? <Alert tone="danger">{error}</Alert> : null}
    </section>
  );
}
