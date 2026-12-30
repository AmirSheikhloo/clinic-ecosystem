"use client";
import {CourseLabel} from "@/features/courses/CourseLabel";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Alert } from "@/components/feedback/Alert";
import { QueryBoundary } from "@/components/feedback/QueryBoundary";
import { useToast, type ToastEmitter } from "@/components/feedback/Toast";
import { useSession } from "@/components/session/SessionProvider";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { SelectMenu, type SelectOption } from "@/components/forms/SelectMenu";
import { Dialog } from "@/components/ui/Dialog";
import { Collapsible } from "@/components/ui/Collapsible";
import { OperationalStatusBadge } from "@/components/dashboard/OperationalStatusBadge";
import { apiJson, buildQuery, type ApiFail } from "@/lib/api";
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
import { AppointmentPackageCoverage } from "@/features/finance/TreatmentPackages";
import type { FinanceDrawerTarget } from "@/features/finance/AppointmentFinanceDrawer";
import { rememberWorkspace, restoreDrawerScroll } from "@/lib/workspace-return";
import { rememberCorrectionReason } from "./correction-draft";
import { CancelPanel } from "./CancelPanel";
import { ClinicalEncounter } from "./ClinicalEncounter";
import { AppointmentNotes } from "./AppointmentNotes";
import { ReschedulePanel } from "./ReschedulePanel";
import type { AppointmentDetails } from "./types";

type Props = {
  appointmentId: string;
  initialMode?: "view" | "reschedule" | "cancel" | "outcome" | "notes";
  restoreScrollTop?: number;
  restoreCorrectionFocus?: boolean;
  onClose: () => void;
  onChanged: () => void;
  onOpenFinance?: (target: FinanceDrawerTarget) => void;
};
type Mode = "view" | "cancel" | "reschedule" | "correct" | "outcome";
type LifecycleAction = "complete" | "no-show";
type CorrectionFact = "performed" | "invoice" | "payment" | "refund" | "adjustment" | "course" | "stock" | "share";
type CorrectionImpact = {
  aggregate_version: number;
  target_status: string;
  facts: Partial<Record<CorrectionFact, boolean>>;
  blocker: string | null;
  restores_capacity: boolean;
  has_resource_conflicts: boolean;
  records_service: boolean;
};
const CORRECTION_FACT_LABELS: Record<CorrectionFact, string> = {
  performed: "سابقهٔ انجام خدمت", invoice: "سند مالی",
  payment: "تخصیص وجه یا اعتبار", refund: "سابقهٔ استرداد", adjustment: "تعدیل مالی",
  course: "جلسهٔ درمانی تکمیل‌شده", stock: "مصرف انبار", share: "سهم ثبت‌شدهٔ درمانگر",
};

const LIFECYCLE_COPY: Record<LifecycleAction, { done: string; replayed: string; fallback: string }> = {
  complete: { done: "نوبت تکمیل شد", replayed: "تکمیل قبلاً ثبت شده بود", fallback: "تکمیل نوبت ناموفق بود" },
  "no-show": { done: "انجام‌نشده ثبت شد", replayed: "انجام‌نشده قبلاً ثبت شده بود", fallback: "ثبت انجام‌نشده ناموفق بود" },
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-[var(--ds-text-muted)]">{label.endsWith(":") ? label : `${label}:`}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}

export function AppointmentDetailsDialog({ appointmentId, initialMode = "view", restoreScrollTop, restoreCorrectionFocus, onClose, onChanged, onOpenFinance }: Props) {
  const { can, me } = useSession();
  const router = useRouter();
  const now = useNow();
  const toast = useToast();
  const [mode, setMode] = useState<Mode>(initialMode === "outcome" || initialMode === "notes" ? "view" : initialMode);
  const [outcomeHint, setOutcomeHint] = useState(initialMode === "outcome");
  const [busy, setBusy] = useState<LifecycleAction | null>(null);
  const [failure, setFailure] = useState<ApiFail | null>(null);




  const [draftDirty, setDraftDirty] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [correctReason, setCorrectReason] = useState("");
  const [correctTarget, setCorrectTarget] = useState("");
  const [correctBusy, setCorrectBusy] = useState(false);
  const [correctionIntent, setCorrectionIntent] = useState<string | null>(null);
  const [impactExpanded, setImpactExpanded] = useState(true);
  const correctionEntry = useRef<HTMLElement | null>(null);
  const [correctionConflicts, setCorrectionConflicts] = useState<OverlapConflict[] | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const reviewing = useRef(false);
  const idem = useIdempotencyKey();
  const query = useApiQuery<AppointmentDetails>(`/api/v1/appointments/${appointmentId}`, "بارگذاری جزئیات نوبت ناموفق بود");
  const detail = query.data;
  const didRestoreScroll = useRef(false);
  useEffect(() => {
    if (detail && !query.loading && !query.error && restoreScrollTop && !didRestoreScroll.current) {
      didRestoreScroll.current = true;
      return restoreDrawerScroll("appointment-dialog", restoreScrollTop);
    }
  }, [detail, query.loading, query.error, restoreScrollTop]);
  const impact = useApiQuery<CorrectionImpact>(mode === "correct" && correctTarget
    ? `/api/v1/appointments/${appointmentId}/correction-impact${buildQuery({ target_status: correctTarget })}`
    : null, "بارگذاری آثار اصلاح وضعیت ناموفق بود", detail?.aggregate_version ?? 0);
  const verifiedImpact = !impact.loading && !impact.error && !impact.refreshing &&
    impact.data?.target_status === correctTarget && impact.data?.aggregate_version === detail?.aggregate_version;
  const currentImpact = verifiedImpact ? impact.data : null;
  const blocker = currentImpact?.blocker;
  const linkedReview = blocker === "correction_linked_facts_require_review";
  const relatedFacts = (Object.keys(CORRECTION_FACT_LABELS) as CorrectionFact[])
    .filter(key => currentImpact?.facts[key]);
  const showImpact = Boolean(relatedFacts.length || currentImpact?.records_service ||
    currentImpact?.restores_capacity || currentImpact?.has_resource_conflicts);

  function done(message: string, feedback: ToastEmitter) {
    feedback.success(message);
    onChanged();
    if (feedback.isOriginOpen()) onClose();
  }

  function backToView(reload: boolean) {
    setMode("view");
    setCorrectionConflicts(null);
    setFailure(null);
    if (reload) query.reload();
  }

  async function markOnlineReviewed() {
    if (!detail || reviewing.current) return;
    reviewing.current = true;
    const feedback = toast.capture();
    setReviewBusy(true);
    setFailure(null);
    const result = await apiJson(`/api/v1/dashboard/online-bookings/${detail.appointment_id}/review`, {
      method: "POST",
      body: {},
      fallbackMessage: "ثبت بررسی رزرو آنلاین ناموفق بود",
    });
    reviewing.current = false;
    setReviewBusy(false);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    feedback.success("بررسی رزرو آنلاین ثبت شد");
    query.reload();
    onChanged();
  }

  async function runLifecycle(action: LifecycleAction) {
    if (!detail || busy) return;
    setBusy(action);
    setFailure(null);
    const copy = LIFECYCLE_COPY[action];
    const feedback = toast.capture();
    const result = await apiJson(`/api/v1/appointments/${detail.appointment_id}/${action}`, {
      method: "POST",
      version: detail.aggregate_version,
      idempotencyKey: idem.keyFor({ id: detail.appointment_id, v: detail.aggregate_version, action }),
      fallbackMessage: copy.fallback,
    });
    setBusy(null);
    if (!result.ok) {
      feedback.failureAfterClose(result.status === 0 || result.status >= 500);
      setFailure(result);
      return;
    }
    idem.reset();
    done(result.replayed ? copy.replayed : copy.done, feedback);
  }

  const hasLifecycle = !!(detail?.can_complete || detail?.can_mark_no_show);
  const hasEdit = !!(detail?.can_cancel || detail?.can_reschedule);
  const canCorrect = !!(detail?.can_correct_outcome ?? detail?.can_correct_to_confirmed);
  const beforeStart = !!detail && now > 0 && now < Date.parse(detail.scheduled_start_at_utc);
  const statusOptions: SelectOption[] = [
    { value: "COMPLETED", label: "انجام‌شده", icon: "check", tone: "green" },
    { value: "CANCELLED", label: "لغوشده", icon: "close", tone: "red" },
    { value: "NO_SHOW", label: "انجام‌نشده", icon: "alert", tone: "orange" },
    { value: "CONFIRMED", label: "در انتظار", icon: "clock", tone: "blue" },
  ];
  const correctionOptions = statusOptions.filter(({ value }) => value !== detail?.status
    && (value !== "NO_SHOW" || !beforeStart)
    && (value !== "CONFIRMED" || (beforeStart && detail?.can_correct_to_confirmed)));
  const validCorrectionTarget = correctionOptions.some(option => option.value === correctTarget);

  // Verify the recorded performance and its history before offering the exceptional workspace.
  const reviewPath = `/appointments/correction/${appointmentId}`;
  const exceptional = useApiQuery<{ appointment: { aggregate_version: number }; history: { state: string }[] }>(
    canCorrect && detail?.status === "COMPLETED" ? `/api/v1/appointments/${appointmentId}/exceptional-review` : null,
    "بررسی امکان رسیدگی استثنایی ناموفق بود", detail?.aggregate_version ?? 0,
  );
  const canReview = !!detail && !exceptional.loading && !exceptional.refreshing &&
    !exceptional.error && exceptional.data?.appointment.aggregate_version === detail.aggregate_version;
  // Both read-only impact endpoints authorize independently. Start them in
  // parallel with exceptional-review; its result gates routing, not dispatch.
  const verifyTarget = (target: string) => canCorrect && detail?.status === "COMPLETED" && correctionOptions.some(option => option.value === target)
    ? `/api/v1/appointments/${appointmentId}/correction-impact${buildQuery({ target_status: target })}` : null;
  const cancellation = useApiQuery<CorrectionImpact>(verifyTarget("CANCELLED"), undefined, detail?.aggregate_version ?? 0);
  const absence = useApiQuery<CorrectionImpact>(verifyTarget("NO_SHOW"), undefined, detail?.aggregate_version ?? 0);
  const linkedTarget = (state: typeof cancellation, target: string) => !state.loading && !state.refreshing && !state.error &&
    state.data?.target_status === target && state.data?.aggregate_version === detail?.aggregate_version &&
    state.data?.blocker === "correction_linked_facts_require_review";
  const allTargetsLinked = correctionOptions.length > 0 && correctionOptions.every(option => {
    if (option.value === "CANCELLED") return linkedTarget(cancellation, "CANCELLED");
    if (option.value === "NO_SHOW") return linkedTarget(absence, "NO_SHOW");
    return false;
  });
  const directReview = canReview && (allTargetsLinked || exceptional.data?.history.some(item => item.state === "AWAITING_EFFECTS"));
  const routingPending = !directReview && (exceptional.loading || exceptional.refreshing ||
    (canReview && (cancellation.loading || cancellation.refreshing || absence.loading || absence.refreshing)));
  const correctionContext = JSON.stringify([me?.account_id, me?.tenant_id, me?.dashboard_scope_revision,
    me?.permissions, appointmentId, detail?.aggregate_version, detail?.status]);
  const preparingCorrection = correctionIntent === correctionContext;
  const didRestoreCorrection = useRef(false);
  useEffect(() => {
    if (!restoreCorrectionFocus || !canCorrect || didRestoreCorrection.current) return;
    const frame = requestAnimationFrame(() => {
      const trigger = document.querySelector<HTMLElement>('[data-testid="appointment-dialog"] [data-testid="appointment-correct-status"]');
      if (!trigger) return;
      trigger.focus({ preventScroll: true });
      didRestoreCorrection.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [restoreCorrectionFocus, canCorrect]);
  const reviewHref = (target?: string) => reviewPath + buildQuery({ target, version: detail?.aggregate_version });
  const rememberCorrection = useCallback((destination: string, target?: string) => {
    if (!detail || !canReview) return;
    if (target && correctReason.trim()) {
      rememberCorrectionReason(me, detail.appointment_id, detail.aggregate_version, target, correctReason);
    }
    const notesOpen = correctionEntry.current?.closest('[role="dialog"]')
      ?.querySelector('[data-testid="appointment-notes-toggle"]')?.getAttribute("aria-expanded") === "true";
    rememberWorkspace(me?.account_id, destination, detail.appointment_id,
      { kind: "appointment", notes: notesOpen, patientId: detail.patient_profile_id, focusCorrection: true }, correctionEntry.current ?? undefined);
  }, [detail, canReview, correctReason, me]);

  const openCorrection = useCallback(() => {
    if (!detail || !canCorrect || busy || correctBusy || query.loading || query.refreshing || query.error) return;
    if (directReview) {
      const destination = reviewPath + buildQuery({ version: detail.aggregate_version });
      rememberCorrection(destination);
      router.push(destination);
      return;
    }
    // The ordinary selector is still fail-closed: submission requires a fresh
    // target-specific impact, and the exceptional link requires canReview.
    setMode("correct"); setImpactExpanded(true); setCorrectReason(""); setCorrectTarget("");
    setFailure(null); setCorrectionConflicts(null);
  }, [detail, canCorrect, busy, correctBusy, query.loading, query.refreshing, query.error,
    directReview, reviewPath, rememberCorrection, router]);

  useEffect(() => {
    if (correctionIntent === null) return;
    const valid = preparingCorrection && mode === "view" && canCorrect &&
      !busy && !correctBusy && !query.loading && !query.refreshing && !query.error;
    if (valid && routingPending) return;
    // Defer the queued click to avoid a synchronous state update in an effect.
    // Cleanup cancels it on drawer close or a changed identity/version/scope.
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      setCorrectionIntent(null);
      if (valid) openCorrection();
    });
    return () => { cancelled = true; };
  }, [correctionIntent, preparingCorrection, mode, canCorrect, busy, correctBusy,
    query.loading, query.refreshing, query.error, routingPending, openCorrection]);

  async function runCorrection(acknowledge = false) {
    if (!detail || correctBusy || !correctReason.trim() || !validCorrectionTarget || !verifiedImpact || impact.data?.blocker) return;
    setCorrectBusy(true);
    setFailure(null);
    const feedback = toast.capture();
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
      feedback.failureAfterClose(result.status === 0 || result.status >= 500);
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
    done(result.replayed ? "اصلاح وضعیت قبلاً ثبت شده بود" : "وضعیت نوبت اصلاح شد", feedback);
  }

  return (
    <Dialog open placement="drawer" size="lg" title="جزئیات نوبت" closeTone="danger" onClose={() => { if (draftDirty) setConfirmDiscard(true); else onClose(); }} testId="appointment-dialog" headerActions={detail && can(P.patientsViewProfile) && !draftDirty
      ? <Link className="ds-btn ds-btn-navigation ds-btn-sm" href={`/patients/${detail.patient_profile_id}`} data-testid="appointment-patient-link"
        onClick={event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          const notes = event.currentTarget.closest('[role="dialog"]')?.querySelector('[data-testid="appointment-notes-toggle"]');
          rememberWorkspace(me?.account_id, `/patients/${detail.patient_profile_id}`, appointmentId,
            { kind: "appointment", notes: notes?.getAttribute("aria-expanded") === "true", patientId: detail.patient_profile_id }, event.currentTarget);
        }}>پرونده بیمار <Icon name="chevronLeft" size="sm" /></Link> : undefined}>
      <QueryBoundary loading={query.loading} error={query.error} deniedWhat="مشاهدهٔ جزئیات نوبت" onRetry={query.reload}>
        {detail ? (
          <div className="space-y-3">
            <p className="text-lg font-semibold text-[var(--ds-heading)]">{detail.patient_first_name} {detail.patient_last_name}</p>
            <section className="space-y-2 rounded-xl border border-[var(--ds-border)] p-3" aria-label="اطلاعات نوبت">
            <h3 className="ds-section-title">اطلاعات نوبت</h3>
            <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2" data-testid="appointment-detail">
              <Row label="وضعیت نوبت">
                <span data-testid="appointment-status"><OperationalStatusBadge appointmentId={detail.appointment_id} status={detail.status} needsStatus={needsOperationalStatus(detail.status, detail.scheduled_end_at_utc, now)} /></span>
              </Row>
              <Row label="خدمت">{detail.service_name}<CourseLabel item={detail}/></Row>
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
                    نتیجهٔ پذیرش را مشخص کنید: «انجام‌نشده» برای انجام‌نشده، یا سایر اقدامات مجاز.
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
                  {(detail.booking_channel === "ONLINE_WEB" || detail.booking_channel === "ONLINE_BOT") &&
                  detail.status === "CONFIRMED" && detail.online_reviewed !== true &&
                  can(P.appointmentsList) ? (
                    <Button
                      variant="subtle" icon="check"
                      loading={reviewBusy}
                      disabled={!!busy || reviewBusy}
                      data-testid="appointment-online-mark-reviewed"
                      onClick={() => void markOnlineReviewed()}
                    >
                      تأیید بررسی
                    </Button>
                  ) : null}
                  {detail.can_complete ? (
                    <Button className="ds-appointment-complete-action" icon="check" loading={busy === "complete"} disabled={!!busy} onClick={() => void runLifecycle("complete")} data-testid="appointment-complete">
                      انجام شد
                    </Button>
                  ) : null}
                  {detail.can_mark_no_show ? (
                    <Button variant="subtle" icon="alert" className="!text-amber-700" loading={busy === "no-show"} disabled={!!busy} onClick={() => { setOutcomeHint(false); void runLifecycle("no-show"); }} data-testid="appointment-no-show">
                      انجام‌نشده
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
                    <Button variant="primary" className="ds-appointment-correct-action" icon="refresh"
                      disabled={!!busy || correctBusy || query.refreshing} loading={preparingCorrection}
                      onClick={event => {
                        correctionEntry.current = event.currentTarget;
                        if (routingPending) setCorrectionIntent(correctionContext);
                        else openCorrection();
                      }}
                      data-testid="appointment-correct-status">{preparingCorrection ? "در حال بررسی…" : "اصلاح وضعیت"}</Button>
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
                {canCorrect ? <p className="ds-hint" data-testid="appointment-terminal-hint">در صورت ثبت اشتباه می‌توانید از «اصلاح وضعیت» استفاده کنید.</p> : null}
                {!hasEdit && !hasLifecycle && !canCorrect ? (
                  <p className="text-sm text-[var(--ds-text-muted)]" data-testid="appointment-readonly">
                    فقط نوبت‌های دستیِ قابل‌اقدام در وضعیت مناسب، با مجوز مربوط، قابل تغییرند.
                  </p>
                ) : null}
              </section>
            ) : null}
            <div hidden={mode !== "view"}>
              <AppointmentNotes key={detail.appointment_id} appointmentId={detail.appointment_id}
                initialOpen={initialMode === "notes"}
                hasActiveNotes={detail.has_operational_notes}
                onChanged={() => { query.reload(); onChanged(); }} onDraftChange={setDraftDirty} />
            </div>
            <Dialog open={confirmDiscard} title="یادداشت ذخیره نشده است" onClose={() => setConfirmDiscard(false)}
              footer={<>
                <Button variant="cancel" onClick={() => setConfirmDiscard(false)}>ادامه ویرایش</Button>
                <Button variant="danger" onClick={onClose}>بستن بدون ذخیره</Button>
              </>}>با بستن نوبت، متن واردشده برای یادداشت از دست می‌رود.</Dialog>
            {mode === "view" && can(P.financeInvoiceView) ? <AppointmentPackageCoverage appointmentId={detail.appointment_id} patientId={detail.patient_profile_id} /> : null}
            {detail.can_view_clinical_encounter && mode === "view" ? <ClinicalEncounter appointmentId={detail.appointment_id} appointmentStatus={detail.status} /> : null}
            {mode === "cancel" ? <CancelPanel appointment={detail} onDone={done} onStale={() => backToView(true)} onBack={() => backToView(false)} /> : null}
            {mode === "reschedule" && detail.can_reschedule ? <ReschedulePanel appointment={detail} onDone={done} onStale={() => backToView(true)} onCancel={() => backToView(false)} /> : null}
            {mode === "correct" && canCorrect ? (
              <Dialog open title="اصلاح وضعیت نوبت" testId="appointment-correct-panel"
                onClose={() => { if (!correctBusy) backToView(false); }}>
              <div className="ds-correction-layout">
                <SelectMenu label="وضعیت جدید" placeholder="انتخاب وضعیت" value={correctTarget} disabled={correctBusy}
                  options={correctionOptions} onChange={(value) => { setCorrectTarget(value); setCorrectReason(""); setImpactExpanded(true); setCorrectionConflicts(null); setFailure(null); }}
                  testId="appointment-correct-target" />
                <div aria-live="polite" className="space-y-2">
                  {exceptional.error && exceptional.error.status !== 403 && exceptional.error.status !== 404 ? <div className="space-y-2">
                    <Alert>{exceptional.error.message}</Alert>
                    <Button size="sm" variant="subtle" onClick={exceptional.reload}>بررسی دوبارهٔ رسیدگی</Button>
                  </div> : null}
                  {impact.loading || impact.refreshing ? <p className="ds-hint">در حال بررسی آثار اصلاح…</p> : null}
                  {impact.error ? <div className="space-y-2"><Alert>{impact.error.message}</Alert>
                    <Button size="sm" variant="subtle" onClick={impact.reload}>بررسی دوباره</Button></div> : null}
                  {blocker ? <Alert tone="warn" testId="correction-blocker">
                    {linkedReview ? "این نوبت سوابق وابسته دارد. برای تغییر وضعیت باید ابتدا همان سوابق بررسی شوند."
                      : failureMessage({ status:409, error:blocker, message:"این اصلاح در وضعیت فعلی مجاز نیست." })}
                  </Alert> : null}
                  {currentImpact && !blocker ? <p className="ds-hint" data-testid="correction-ordinary-help">
                    دلیل اصلاح در سوابق نوبت ثبت می‌شود.
                  </p> : null}
                </div>
                {showImpact && currentImpact ? <div className="ds-correction-disclosure" data-testid="appointment-correction-impact">
                  <Button variant="ghost" size="sm" className="ds-correction-disclosure-trigger"
                    aria-expanded={impactExpanded} aria-controls="appointment-impact-details"
                    onClick={() => setImpactExpanded(!impactExpanded)}><Icon name="info" size="sm" /> آثار اصلاح وضعیت <Icon name={impactExpanded ? "chevronUp" : "chevronDown"} size="sm" /></Button>
                  <Collapsible open={impactExpanded} id="appointment-impact-details" label="آثار اصلاح وضعیت">
                    <div className="ds-correction-effects text-sm">
                      {relatedFacts.length ? <ul className="ds-correction-effect-list">
                        {relatedFacts.map(fact => <li key={fact}>{CORRECTION_FACT_LABELS[fact]}</li>)}
                      </ul> : null}
                      {currentImpact.records_service ? <p>ثبت انجام خدمت و مصرف اقلام تعریف‌شده در دستور خدمت</p> : null}
                      {currentImpact.restores_capacity ? <p>رزرو دوبارهٔ ظرفیت و بررسی تعارض منابع</p> : null}
                      {currentImpact.has_resource_conflicts ? <p>منبع این نوبت رزرو دیگری دارد. {blocker ? "زمان یا منبع را با مسئول نوبت‌دهی بررسی کنید." : "ادامهٔ اصلاح به بررسی و تأیید تعارض نیاز دارد."}</p> : null}
                      <p className="ds-hint">سوابق ثبت‌شده حفظ می‌شوند.</p>
                      {linkedReview ? <p className="ds-hint">دریافت، بازپرداخت و اصلاح سوابق در گردش مربوط به هر عملیات ثبت می‌شوند.</p> : null}
                    </div>
                  </Collapsible>
                </div> : null}
                {currentImpact && !blocker ? <label className="grid gap-1 text-sm">
                  دلیل اصلاح وضعیت
                  <input className="ds-input" placeholder="دلیل اصلاح را وارد کنید" value={correctReason}
                    onChange={(e) => setCorrectReason(e.target.value)} maxLength={200} required disabled={correctBusy}
                    data-testid="appointment-correct-reason" />
                </label> : null}
                <div className="ds-correction-actions" data-testid="correction-actions">
                  {currentImpact && !blocker ? <Button variant="warning" loading={correctBusy}
                    disabled={!correctReason.trim() || !validCorrectionTarget || correctBusy || !verifiedImpact}
                    onClick={() => void runCorrection()} data-testid="appointment-correct-submit">
                    ثبت اصلاح وضعیت
                  </Button> : null}
                  {linkedReview && canReview && ["CANCELLED", "NO_SHOW"].includes(correctTarget) ? <Link className="ds-btn ds-btn-warning"
                    data-testid="open-exceptional-review" href={reviewHref(correctTarget)}
                    onClick={event => rememberCorrection(event.currentTarget.href, correctTarget)}>رسیدگی استثنایی</Link> : null}
                  {!correctTarget && canReview ? <Link className="ds-btn ds-btn-subtle"
                    data-testid="review-recorded-performance" href={reviewHref()}
                    onClick={event => rememberCorrection(event.currentTarget.href)}>بررسی ثبت انجام خدمت</Link> : null}
                  {linkedReview && onOpenFinance && can(P.financeInvoiceView) && currentImpact &&
                    (currentImpact.facts.invoice || currentImpact.facts.payment || currentImpact.facts.refund || currentImpact.facts.adjustment)
                    ? <Button variant="subtle" icon="wallet" data-testid="correction-review-finance"
                      onClick={() => onOpenFinance({
                        appointmentId: detail.appointment_id, patientId: detail.patient_profile_id,
                        patientName: `${detail.patient_first_name} ${detail.patient_last_name}`, serviceName: detail.service_name,
                      })}>بررسی سوابق مالی</Button> : null}
                  <Button variant="cancel" disabled={correctBusy} onClick={() => backToView(false)}>انصراف</Button>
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
              </div>
              </Dialog>
            ) : null}

          </div>
        ) : null}
      </QueryBoundary>
    </Dialog>
  );
}
