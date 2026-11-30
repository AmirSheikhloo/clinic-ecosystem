"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Alert } from "@/components/feedback/Alert";
import { QueryBoundary } from "@/components/feedback/QueryBoundary";
import { useToast } from "@/components/feedback/Toast";
import { useSession } from "@/components/session/SessionProvider";
import { Button } from "@/components/ui/Button";
import { SelectField } from "@/components/forms/SelectField";
import { Dialog } from "@/components/ui/Dialog";
import { OperationalStatusBadge } from "@/components/dashboard/OperationalStatusBadge";
import { apiJson, type ApiFail } from "@/lib/api";
import { extractOverlapConflicts, formatTehran, sortedConflictIds, type OverlapConflict } from "@/lib/client";
import { OverlapDialog } from "@/features/reception/OverlapDialog";
import { bookingChannelLabel } from "@/lib/format/status";
import { needsOperationalStatus } from "@/lib/format/operational-status";
import { useNow } from "@/lib/use-now";
import { P } from "@/lib/permissions";
import { resourceTypeLabel } from "@/lib/resources";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { failureMessage } from "./action-errors";
import type { FinanceDrawerTarget } from "@/features/finance/AppointmentFinanceDrawer";
import { CancelPanel } from "./CancelPanel";
import { ReschedulePanel } from "./ReschedulePanel";
import type { AppointmentDetails } from "./types";

type Props = {
  appointmentId: string;
  initialMode?: "view" | "reschedule" | "cancel" | "outcome";
  onClose: () => void;
  onChanged: () => void;
  onOpenFinance?: (target: FinanceDrawerTarget) => void;
};
type Mode = "view" | "cancel" | "reschedule" | "correct" | "outcome";
type LifecycleAction = "check-in" | "complete" | "no-show";

const LIFECYCLE_COPY: Record<LifecycleAction, { done: string; replayed: string; fallback: string }> = {
  "check-in": { done: "حضور ثبت شد", replayed: "ثبت حضور قبلاً انجام شده بود", fallback: "ثبت حضور ناموفق بود" },
  complete: { done: "نوبت تکمیل شد", replayed: "تکمیل قبلاً ثبت شده بود", fallback: "تکمیل نوبت ناموفق بود" },
  "no-show": { done: "عدم حضور ثبت شد", replayed: "عدم حضور قبلاً ثبت شده بود", fallback: "ثبت عدم حضور ناموفق بود" },
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-[var(--ds-text-muted)]">{label.endsWith(":") ? label : `${label}:`}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}

export function AppointmentDetailsDialog({ appointmentId, initialMode = "view", onClose, onChanged, onOpenFinance }: Props) {
  const { can } = useSession();
  const now = useNow();
  const toast = useToast();
  const [mode, setMode] = useState<Mode>(initialMode === "outcome" ? "view" : initialMode);
  const [outcomeHint, setOutcomeHint] = useState(initialMode === "outcome");
  const [busy, setBusy] = useState<LifecycleAction | null>(null);
  const [failure, setFailure] = useState<ApiFail | null>(null);
  const [histReason, setHistReason] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [histBusy, setHistBusy] = useState(false);
  const [histMsg, setHistMsg] = useState<string | null>(null);
  const [correctReason, setCorrectReason] = useState("");
  const [correctTarget, setCorrectTarget] = useState("");
  const [correctBusy, setCorrectBusy] = useState(false);
  const [correctionConflicts, setCorrectionConflicts] = useState<OverlapConflict[] | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const idem = useIdempotencyKey();
  const query = useApiQuery<AppointmentDetails>(`/api/v1/appointments/${appointmentId}`, "بارگذاری جزئیات نوبت ناموفق بود");
  const hist = useApiQuery<{ entry: { late_entry_reason: string; recorded_at_utc: string } | null }>(
    `/api/v1/appointments/${appointmentId}/historical-entry`,
    "بارگذاری سابقهٔ ثبت دیرهنگام ناموفق بود",
  );
  const detail = query.data;

  function done(message: string) {
    toast.success(message);
    onChanged();
    onClose();
  }

  function backToView(reload: boolean) {
    setMode("view");
    setCorrectionConflicts(null);
    setFailure(null);
    if (reload) query.reload();
  }

  async function markOnlineReviewed() {
    if (!detail || reviewBusy) return;
    setReviewBusy(true);
    setFailure(null);
    const result = await apiJson(`/api/v1/dashboard/online-bookings/${detail.appointment_id}/review`, {
      method: "POST",
      body: {},
      fallbackMessage: "ثبت بررسی رزرو آنلاین ناموفق بود",
    });
    setReviewBusy(false);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    toast.success("بررسی رزرو آنلاین ثبت شد");
    query.reload();
    onChanged();
  }

  async function runLifecycle(action: LifecycleAction) {
    if (!detail || busy) return;
    setBusy(action);
    setFailure(null);
    const copy = LIFECYCLE_COPY[action];
    const result = await apiJson(`/api/v1/appointments/${detail.appointment_id}/${action}`, {
      method: "POST",
      version: detail.aggregate_version,
      idempotencyKey: idem.keyFor({ id: detail.appointment_id, v: detail.aggregate_version, action }),
      fallbackMessage: copy.fallback,
    });
    setBusy(null);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    idem.reset();
    done(result.replayed ? copy.replayed : copy.done);
  }

  const hasLifecycle = !!(detail?.can_check_in || detail?.can_complete || detail?.can_mark_no_show);
  const hasEdit = !!(detail?.can_cancel || detail?.can_reschedule);
  const canCorrect = !!(detail?.can_correct_outcome ?? detail?.can_correct_to_confirmed);
  const beforeStart = !!detail && now > 0 && now < Date.parse(detail.scheduled_start_at_utc);
  const correctionOptions = [
    { value: "COMPLETED", label: "انجام‌شده" },
    { value: "CANCELLED", label: "لغوشده" },
    ...(!beforeStart ? [{ value: "NO_SHOW", label: "عدم حضور" }] : []),
    ...(beforeStart && detail?.can_correct_to_confirmed ? [{ value: "CONFIRMED", label: "در انتظار" }] : []),
  ].filter((option) => option.value !== detail?.status && !(detail?.status === "CHECKED_IN" && ["COMPLETED", "CANCELLED"].includes(option.value)));
  const validCorrectionTarget = correctionOptions.some(option => option.value === correctTarget);

  async function runCorrection(acknowledge = false) {
    if (!detail || correctBusy || !correctReason.trim() || !validCorrectionTarget) return;
    setCorrectBusy(true);
    setFailure(null);
    const body = { reason: correctReason.trim(), target_status: correctTarget, acknowledge_overlap: acknowledge, acknowledged_conflict_ids: acknowledge && correctionConflicts ? sortedConflictIds(correctionConflicts) : [] };
    const result = await apiJson(`/api/v1/appointments/${detail.appointment_id}/correct-status`, {
      method: "POST",
      version: detail.aggregate_version,
      body,
      idempotencyKey: idem.keyFor({ id: detail.appointment_id, v: detail.aggregate_version, action: "correct", body }),
      fallbackMessage: "اصلاح وضعیت ناموفق بود",
    });
    setCorrectBusy(false);
    if (!result.ok) {
      const conflicts = extractOverlapConflicts(result.body);
      if (conflicts && conflicts.length > 0 && can(P.allowManualOverbooking)) {
        setCorrectionConflicts(conflicts);
        return;
      }
      setCorrectionConflicts(null);
      setFailure(result);
      return;
    }
    setCorrectionConflicts(null);
    idem.reset();
    done(result.replayed ? "اصلاح وضعیت قبلاً ثبت شده بود" : "وضعیت نوبت اصلاح شد");
  }

  return (
    <Dialog open placement="drawer" size="lg" title="جزئیات نوبت" closeTone="danger" onClose={onClose} testId="appointment-dialog">
      <QueryBoundary loading={query.loading} error={query.error} deniedWhat="مشاهدهٔ جزئیات نوبت" onRetry={query.reload}>
        {detail ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-lg font-semibold text-[var(--ds-heading)]">
                {can(P.patientsViewProfile) ? (
                  <Link className="hover:underline" href={`/patients/${detail.patient_profile_id}`} data-testid="appointment-patient-link">
                    {detail.patient_first_name} {detail.patient_last_name}
                  </Link>
                ) : (
                  `${detail.patient_first_name} ${detail.patient_last_name}`
                )}
              </p>
              <span data-testid="appointment-status">
                <OperationalStatusBadge appointmentId={detail.appointment_id} status={detail.status} needsStatus={needsOperationalStatus(detail.status, detail.scheduled_end_at_utc, now)} />
              </span>
            </div>
            {["COMPLETED", "CANCELLED", "NO_SHOW", "EXPIRED_HOLD"].includes(detail.status) ? (
              <p className="ds-hint" data-testid="appointment-terminal-hint">
                وضعیت این نوبت نهایی شده است. عملیات عادی پذیرش در دسترس نیست
                {canCorrect ? "؛ در صورت ثبت اشتباه می‌توانید از «اصلاح وضعیت» استفاده کنید." : "."}
              </p>
            ) : null}
            <section className="space-y-2 rounded-xl border border-[var(--ds-border)] p-3" aria-label="اطلاعات نوبت">
            <h3 className="ds-section-title">اطلاعات نوبت</h3>
            <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2" data-testid="appointment-detail">
              <Row label="خدمت">{detail.service_name}</Row>
              <Row label="روش نوبت‌گیری">{bookingChannelLabel(detail.booking_channel)}</Row>
              {String(detail.booking_channel || "").startsWith("ONLINE") ? (
                <Row label="وضعیت بررسی آنلاین">
                  {detail.online_reviewed ? "بررسی‌شده" : "بررسی‌نشده"}
                </Row>
              ) : null}
              <Row label="زمان نوبت"><span className="tabular-nums">{formatTehran(detail.scheduled_start_at_utc)}</span></Row>
            </dl>
            </section>
            <section className="rounded-xl border border-[var(--ds-border)] p-3" aria-label="منابع تخصیص‌یافته">
              <h3 className="ds-section-title mb-2">درمانگر و منابع نوبت</h3>
              <ul className="space-y-1 text-sm" data-testid="appointment-allocations">
                {[...detail.allocations].sort((a, b) => Number(b.resource_type === "PRACTITIONER") - Number(a.resource_type === "PRACTITIONER")).map((a) => (
                  <li key={a.resource_id} className="flex items-center gap-2" data-resource-type={a.resource_type}>
                    <span className="text-[var(--ds-text-muted)]">{a.resource_type === "PRACTITIONER" ? "درمانگر" : resourceTypeLabel(a.resource_type)}:</span>
                    <span className="font-medium">{a.resource_name}</span>
                  </li>
                ))}
                {!detail.allocations.some((a) => a.resource_type === "PRACTITIONER") ? (
                  <li className="flex items-center gap-2">
                    <span className="text-[var(--ds-text-muted)]">درمانگر:</span>
                    <span className="font-medium">{detail.practitioner_names?.filter(Boolean).join("، ") || detail.practitioner_name || "تخصیص ثبت نشده"}</span>
                  </li>
                ) : null}
              </ul>
              {detail.missing_required_resources && detail.missing_required_resources.length > 0 ? (
                <div className="mt-3">
                  <Alert tone="warn" testId="appointment-missing-resources">
                    منابع الزامی خدمت تخصیص نشده‌اند:{" "}
                    {detail.missing_required_resources
                      .map((m) => `${resourceTypeLabel(m.required_resource_type)} (${m.quantity_required})`)
                      .join("، ")}
                    . از پیکربندی خدمات و منابع برای تکمیل الزام استفاده کنید.
                  </Alert>
                </div>
              ) : null}
            </section>

            {mode === "view" || (mode === "reschedule" && !detail.can_reschedule) ? (
              <section className="space-y-3 border-t border-[var(--ds-border)] pt-4" aria-label="عملیات نوبت">
                <h3 className="ds-section-title">مدیریت نوبت</h3>
                {outcomeHint ? (
                  <Alert tone="warn" testId="appointment-outcome-hint">
                    نتیجهٔ پذیرش را مشخص کنید: «عدم حضور» برای انجام‌نشده، یا سایر اقدامات مجاز.
                  </Alert>
                ) : null}
                <div className="ds-drawer-actions">
                  {onOpenFinance && can(P.financeInvoiceView) ? (
                    <Button
                      variant="primary" className="ds-appointment-finance-action" icon="wallet"
                      disabled={!!busy || reviewBusy}
                      data-testid="appointment-open-finance"
                      onClick={() =>
                        onOpenFinance({
                          appointmentId: detail.appointment_id,
                          patientId: detail.patient_profile_id,
                          patientName: `${detail.patient_first_name} ${detail.patient_last_name}`,
                          serviceName: detail.service_name,
                        })
                      }
                    >
                      مدیریت مالی
                    </Button>
                  ) : null}
                  {String(detail.booking_channel || "").startsWith("ONLINE") &&
                  detail.online_reviewed !== true &&
                  can(P.appointmentsList) ? (
                    <Button
                      variant="subtle"
                      loading={reviewBusy}
                      disabled={!!busy || reviewBusy}
                      data-testid="appointment-online-mark-reviewed"
                      onClick={() => void markOnlineReviewed()}
                    >
                      بررسی شد
                    </Button>
                  ) : null}
                  {detail.can_check_in ? (
                    <Button icon="user" loading={busy === "check-in"} disabled={!!busy} onClick={() => void runLifecycle("check-in")} data-testid="appointment-check-in">
                      ثبت حضور
                    </Button>
                  ) : null}
                  {detail.can_complete ? (
                    <Button className="ds-appointment-complete-action" icon="check" loading={busy === "complete"} disabled={!!busy} onClick={() => void runLifecycle("complete")} data-testid="appointment-complete">
                      انجام شد
                    </Button>
                  ) : null}
                  {detail.can_mark_no_show ? (
                    <Button variant="subtle" icon="alert" className="!text-amber-700" loading={busy === "no-show"} disabled={!!busy} onClick={() => { setOutcomeHint(false); void runLifecycle("no-show"); }} data-testid="appointment-no-show">
                      عدم حضور
                    </Button>
                  ) : null}
                  {detail.can_reschedule ? (
                    <Button variant="subtle" icon="calendarClock" disabled={!!busy} onClick={() => setMode("reschedule")} data-testid="appointment-reschedule">
                      تغییر زمان
                    </Button>
                  ) : null}
                  {detail.can_cancel ? (
                    <Button variant="danger-solid" className="ds-appointment-cancel-action" icon="close" disabled={!!busy} onClick={() => setMode("cancel")} data-testid="appointment-cancel">
                      لغو نوبت
                    </Button>
                  ) : null}
                  {canCorrect ? (
                    <Button
                      variant="primary"
                      className="ds-appointment-correct-action"
                      icon="refresh"
                      disabled={!!busy}
                      onClick={() => { setMode("correct"); setCorrectReason(""); setCorrectTarget(""); setFailure(null); setCorrectionConflicts(null); }}
                      data-testid="appointment-correct-status"
                    >
                      اصلاح وضعیت
                    </Button>
                  ) : null}
                </div>
                {failure ? (
                  <div className="space-y-2" data-testid="lifecycle-error">
                    <Alert>{failureMessage(failure)}</Alert>
                    {failure.status === 412 ? (
                      <Button variant="ghost" onClick={() => backToView(true)}>بارگذاری مجدد جزئیات</Button>
                    ) : null}
                  </div>
                ) : null}
                {!hasEdit && !hasLifecycle && !canCorrect ? (
                  <p className="text-sm text-[var(--ds-text-muted)]" data-testid="appointment-readonly">
                    فقط نوبت‌های دستیِ قابل‌اقدام در وضعیت مناسب، با مجوز مربوط، قابل تغییرند.
                  </p>
                ) : null}
              </section>
            ) : null}
            {mode === "cancel" ? <CancelPanel appointment={detail} onDone={done} onStale={() => backToView(true)} onBack={() => backToView(false)} /> : null}
            {mode === "reschedule" && detail.can_reschedule ? <ReschedulePanel appointment={detail} onDone={done} onStale={() => backToView(true)} onCancel={() => backToView(false)} /> : null}
            {mode === "correct" && canCorrect ? (
              <section className="space-y-3 border-t border-[var(--ds-border)] pt-4" data-testid="appointment-correct-panel" aria-label="اصلاح وضعیت نوبت">
                <h3 className="ds-section-title">اصلاح وضعیت نوبت</h3>
                <SelectField label="وضعیت جدید" value={correctTarget} disabled={correctBusy} onChange={(e) => { setCorrectTarget(e.target.value); setCorrectionConflicts(null); setFailure(null); }} data-testid="appointment-correct-target">
                  <option value="">انتخاب وضعیت</option>
                  {correctionOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </SelectField>
                {correctTarget === "COMPLETED" ? <Alert tone="warn">با ثبت این اصلاح تأیید می‌کنید که خدمت واقعاً انجام شده است.</Alert> : null}
                <p className="ds-hint">سوابق قبلی حضور و خدمت حذف نمی‌شوند.</p>
                <input
                  className="ds-input"
                  placeholder="دلیل اصلاح وضعیت (الزامی)"
                  value={correctReason}
                  onChange={(e) => setCorrectReason(e.target.value)}
                  maxLength={200}
                  data-testid="appointment-correct-reason"
                />
                <div className="ds-drawer-actions">
                  <Button
                    variant="warning"
                    loading={correctBusy}
                    disabled={!correctReason.trim() || !validCorrectionTarget || correctBusy}
                    title={!correctReason.trim() ? "دلیل اصلاح وضعیت الزامی است" : undefined}
                    onClick={() => void runCorrection()}
                    data-testid="appointment-correct-submit"
                  >
                    ثبت اصلاح وضعیت
                  </Button>
                  <Button variant="cancel" disabled={correctBusy} onClick={() => backToView(false)}>
                    انصراف
                  </Button>
                </div>
                {failure ? (
                  <div className="space-y-2" data-testid="lifecycle-error">
                    <Alert>{failureMessage(failure)}</Alert>
                    {failure.status === 412 ? (
                      <Button variant="ghost" onClick={() => backToView(true)}>بارگذاری مجدد جزئیات</Button>
                    ) : null}
                  </div>
                ) : null}
                {correctionConflicts ? <OverlapDialog conflicts={correctionConflicts} submitting={correctBusy} confirmLabel="تأیید تداخل و اصلاح وضعیت" onConfirm={() => void runCorrection(true)} onDismiss={() => { if (!correctBusy) setCorrectionConflicts(null); }} /> : null}
              </section>
            ) : null}
            {mode === "view" ? (
            <section className="space-y-2 border-t border-[var(--ds-border)] pt-4" data-testid="historical-entry">
              <button type="button" className="ds-btn ds-btn-subtle w-full justify-between" aria-expanded={historyOpen} onClick={() => setHistoryOpen((v) => !v)} data-testid="historical-toggle">
                سوابق و ثبت با تأخیر
                <span aria-hidden="true">{historyOpen ? "−" : "+"}</span>
              </button>
              {historyOpen ? <div className="space-y-2">
              <p className="ds-hint">فقط وقتی اطلاعات یک نوبت گذشته دیرتر وارد سامانه شده است، دلیل تأخیر را ثبت کنید. این کار وضعیت پذیرش را تغییر نمی‌دهد و جایگزین اصلاح وضعیت نیست.</p>
              {hist.data?.entry ? (
                <p className="text-sm">
                  دلیل: {hist.data.entry.late_entry_reason}
                  <span className="ms-2 tabular-nums text-[var(--ds-text-muted)]">
                    ثبت: {formatTehran(hist.data.entry.recorded_at_utc)}
                  </span>
                </p>
              ) : can(P.appointmentsSchedule) ? (
                <div className="flex flex-col gap-2">
                  <input
                    className="ds-input"
                    placeholder="دلیل ثبت دیرهنگام"
                    value={histReason}
                    onChange={(e) => setHistReason(e.target.value)}
                    data-testid="historical-reason"
                  />
                  <Button
                    loading={histBusy}
                    disabled={!histReason.trim()}
                    title={!histReason.trim() ? "دلیل ثبت دیرهنگام الزامی است" : undefined}
                    onClick={async () => {
                      setHistBusy(true);
                      setHistMsg(null);
                      const result = await apiJson(`/api/v1/appointments/${appointmentId}/historical-entry`, {
                        method: "POST",
                        body: { late_entry_reason: histReason.trim() },
                      });
                      setHistBusy(false);
                      if (!result.ok) {
                        setHistMsg(result.message);
                        return;
                      }
                      setHistReason("");
                      hist.reload();
                      onChanged();
                      toast.success("ثبت تاریخی ذخیره شد");
                    }}
                    data-testid="historical-save"
                  >
                    ثبت با دلیل و زمان واقعی
                  </Button>
                  {histMsg ? <Alert>{histMsg}</Alert> : null}
                </div>
              ) : (
                <p className="text-sm text-[var(--ds-text-muted)]">ثبت تاریخی موجود نیست.</p>
              )}
              </div> : null}
            </section>

            ) : null}
          </div>
        ) : null}
      </QueryBoundary>
    </Dialog>
  );
}
