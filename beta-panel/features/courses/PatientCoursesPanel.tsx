"use client";

/**
 * Patient dossier hook for pay-per-session treatment courses (Task 34 R2 §9).
 * Prepaid entitlement remains disabled; UI never offers package redemption.
 */
import { Alert } from "@/components/feedback/Alert";
import { EmptyState } from "@/components/feedback/EmptyState";
import { useSession } from "@/components/session/SessionProvider";
import { Button } from "@/components/ui/Button";
import { apiJson } from "@/lib/api";
import { formatJalaliFromTehranYmd } from "@/lib/format/jalali";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { FormEvent, useMemo, useState } from "react";
import { SearchableCombobox } from "@/components/forms/SearchableCombobox";
import { SelectField } from "@/components/forms/SelectField";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { CoursePolicyFields, validCoursePolicy, type CoursePolicy, type TemplateList } from "./course-policy";

type CourseRow = {
  id: string;
  service_id: string;
  service_name?: string | null;
  planned_sessions: number;
  completed_session_count: number;
  status: string;
  billing_mode: string;
  next_suggested_date_tehran: string | null;
  last_completion_date_tehran: string | null;
  interval_kind: string;
  interval_value: number;
  reminder_lead_days: number;
  aggregate_version: number;
  prepaid_enabled: boolean;
};

type CourseList = {
  items: CourseRow[];
  prepaid_entitlement_enabled: boolean;
};

const STATUS_FA: Record<string, string> = {
  ACTIVE: "فعال",
  PAUSED: "متوقف",
  REASSESSMENT_REQUIRED: "نیاز به بازنگری",
  COMPLETED: "تمام‌شده",
  TERMINATED: "خاتمه‌یافته",
};

export function PatientCoursesPanel({ patientId }: { patientId: string }) {
  const { can, status } = useSession();
  const [refresh, setRefresh] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showEnroll, setShowEnroll] = useState(false);
  const [serviceId, setServiceId] = useState("");
  const [policy, setPolicy] = useState<CoursePolicy>({ planned_sessions: 4, interval_kind: "JALALI_CALENDAR_MONTH", interval_value: 1, reminder_lead_days: 2 });
  const [versionId, setVersionId] = useState("");
  const [terminate, setTerminate] = useState<CourseRow | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const intent = useIdempotencyKey();
  const [enrolling, setEnrolling] = useState(false);
  const allowed = can(P.coursesView) || can(P.coursesManage);
  const query = useApiQuery<CourseList>(
    status === "ready" && allowed ? `/api/v1/courses/patients/${patientId}` : null,
    "بارگذاری دوره‌های درمان ناموفق بود",
    refresh,
  );
  const services = useApiQuery<{ items?: Array<{ id: string; service_name: string; is_active?: boolean }> } | Array<{ id: string; service_name: string; is_active?: boolean }>>(
    status === "ready" && can(P.coursesManage) && showEnroll ? "/api/v1/catalog/services" : null,
    "بارگذاری خدمات ناموفق بود",
  );
  const serviceOptions = useMemo(() => {
    const raw = services.data;
    const items = Array.isArray(raw) ? raw : (raw?.items ?? []);
    return items.filter((s) => s.is_active !== false).map((s) => ({ value: s.id, label: s.service_name }));
  }, [services.data]);

  const templates = useApiQuery<TemplateList>(status === "ready" && can(P.coursesManage) && showEnroll ? "/api/v1/courses/templates" : null, "بارگذاری قالب دوره ناموفق بود");
  const eligible = (templates.data?.items ?? []).filter((t) => t.is_active && t.template_version_id && t.billing_mode === "PAY_PER_SESSION" && t.scheduling_mode === "ROLLING" && t.planned_sessions !== null && t.interval_value !== null && t.reminder_lead_days !== null && (t.interval_kind === "JALALI_CALENDAR_MONTH" || t.interval_kind === "FIXED_DAYS") && t.service_id === serviceId);
  const blocked = !!busyId || enrolling || query.loading || query.refreshing || !!query.error;
  if (!allowed) return null;

  async function pauseOrResume(
    course: CourseRow,
    next: "PAUSED" | "ACTIVE" | "TERMINATED" | "REASSESSMENT_REQUIRED",
  ) {
    if (!can(P.coursesManage) || blocked) return;
    setBusyId(course.id);
    setError(null);
    setMessage(null);
    const result = await apiJson(`/api/v1/courses/${course.id}/lifecycle`, {
      method: "POST",
      version: course.aggregate_version,
      body: { status: next },
      fallbackMessage: "تغییر وضعیت دوره ناموفق بود",
    });
    setBusyId(null);
    if (!result.ok) {
      setError(result.message);
      setTerminate(null);
      query.reload();
      return;
    }
    setTerminate(null);
    setMessage("وضعیت دوره به‌روزرسانی شد");
    setRefresh((v) => v + 1);
  }

  async function enroll(event: FormEvent) {
    event.preventDefault();
    if (!can(P.coursesManage) || blocked || services.loading || services.error) return;
    if (!serviceId) {
      setError("انتخاب خدمت الزامی است");
      return;
    }
    if (!validCoursePolicy(policy) || (versionId && !eligible.some((t) => t.template_version_id === versionId))) {
      setError("اطلاعات دوره یا نسخه قالب معتبر نیست");
      return;
    }
    setEnrolling(true);
    setError(null);
    setMessage(null);
    const body = { patient_id: patientId, service_id: serviceId, ...policy, template_version_id: versionId || null, prepaid_entitlement_enabled: false };
    const result = await apiJson("/api/v1/courses/enroll", {
      method: "POST",
      idempotencyKey: intent.keyFor(body),
      body,
      fallbackMessage: "ثبت دوره ناموفق بود",
    });
    setEnrolling(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    intent.reset();
    setShowEnroll(false);
    setServiceId("");
    setVersionId("");
    setMessage("دوره ثبت شد");
    setRefresh((v) => v + 1);
  }

  return (
    <section className="space-y-3" data-testid="patient-courses-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="ds-section-title">دوره‌های درمان (پرداخت هر جلسه)</h2>
        <div className="flex flex-wrap gap-2">
          {can(P.coursesManage) ? (
            <Button
              variant={showEnroll ? "subtle" : "primary"}
              size="sm"
              disabled={blocked}
              onClick={() => setShowEnroll((v) => !v)}
              data-testid="courses-toggle-enroll"
            >
              {showEnroll ? "بستن فرم" : "ثبت دوره"}
            </Button>
          ) : null}
          <Button variant="ghost" icon="refresh" onClick={() => setRefresh((v) => v + 1)}>
            به‌روزرسانی
          </Button>
        </div>
      </div>
      <p className="ds-hint">
        یادآوری نوبت بعدی از تاریخ اتمام واقعی محاسبه می‌شود — نه از نوبت‌دهی یا پرداخت.
        بسته پیش‌پرداخت غیرفعال است.
      </p>
      {error ? <Alert testId="courses-action-error">{error}</Alert> : null}
      {message ? <Alert tone="ok" testId="courses-action-msg">{message}</Alert> : null}
      {query.error ? <><Alert>{query.error.message}</Alert><Button variant="ghost" onClick={query.reload}>تلاش دوباره</Button></> : null}
      {query.loading || query.refreshing ? <p role="status" className="ds-hint">در حال دریافت دوره‌ها…</p> : null}
      {showEnroll && can(P.coursesManage) ? (
        <form className="ds-card space-y-3 p-4" onSubmit={(e) => void enroll(e)} data-testid="courses-enroll-form">
          <SearchableCombobox
            label="خدمت دوره"
            options={serviceOptions}
            value={serviceId}
            onChange={(id) => { setServiceId(id); setVersionId(""); }}
            testId="courses-enroll-service"
          />
          {templates.error ? <Alert>{templates.error.message}؛ ثبت دستی همچنان ممکن است.</Alert> : null}
          <SelectField label="قالب دوره (اختیاری)" value={versionId} disabled={enrolling || templates.loading || !serviceId} data-testid="courses-enroll-template"
            onChange={(e) => {
              const id = e.target.value;
              setVersionId(id);
              const t = eligible.find((item) => item.template_version_id === id);
              if (t && t.planned_sessions !== null && t.interval_value !== null && t.reminder_lead_days !== null && (t.interval_kind === "FIXED_DAYS" || t.interval_kind === "JALALI_CALENDAR_MONTH")) {
                setPolicy({ planned_sessions: t.planned_sessions, interval_kind: t.interval_kind, interval_value: t.interval_value, reminder_lead_days: t.reminder_lead_days });
              }
            }}>
            <option value="">ثبت دستی</option>
            {eligible.map((t) => <option key={t.id} value={t.template_version_id!}>{t.template_name} — نسخه {t.version_no}</option>)}
          </SelectField>
          <CoursePolicyFields value={policy} onChange={setPolicy} disabled={enrolling} prefix="courses-enroll" />
          <Button
            type="submit"
            loading={enrolling}
            disabled={blocked || !serviceId || services.loading || !!services.error || !validCoursePolicy(policy)}
            title={!serviceId ? "انتخاب خدمت دوره الزامی است" : undefined}
            data-testid="courses-enroll-submit"
          >
            ثبت دوره پرداخت-هر-جلسه
          </Button>
        </form>
      ) : null}
      {!query.loading && !query.error && query.data && query.data.items.length === 0 && !showEnroll ? (
        <EmptyState
          title="دوره‌ای ثبت نشده"
          description={can(P.coursesManage) ? "با «ثبت دوره» دورهٔ پرداخت-هر-جلسه بسازید." : "دوره‌ای برای این بیمار ثبت نشده است."}
        />
      ) : !query.error && (query.data?.items.length ?? 0) > 0 ? (
        <ul className="space-y-2">
          {(query.data?.items ?? []).map((c) => (
            <li key={c.id} className="ds-card px-4 py-3 text-sm" data-testid="patient-course-row">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium">
                  {c.service_name?.trim() || "خدمت دوره"}
                  <span className="ms-2 tabular-nums text-[var(--ds-text-muted)]">
                    {c.completed_session_count}/{c.planned_sessions} جلسه · {STATUS_FA[c.status] ?? "نامشخص"}
                  </span>
                </span>
                <span className="text-[var(--ds-text-muted)]">پرداخت هر جلسه</span>
              </div>
              <progress className="mt-2 w-full" max={c.planned_sessions} value={c.completed_session_count} aria-label="پیشرفت دوره" />
              <p className="mt-1 text-[var(--ds-text-muted)]">
                فاصله: {c.interval_value}{" "}
                {c.interval_kind === "FIXED_DAYS" ? "روز" : "ماه جلالی"} · یادآوری{" "}
                {c.reminder_lead_days} روز قبل
              </p>
              {c.last_completion_date_tehran ? (
                <p className="tabular-nums">
                  آخرین اتمام: {formatJalaliFromTehranYmd(c.last_completion_date_tehran)}
                </p>
              ) : null}
              {c.status === "ACTIVE" && c.next_suggested_date_tehran ? (
                <p className="tabular-nums" data-testid="course-next-suggested">
                  پیشنهاد مراجعه بعدی: {formatJalaliFromTehranYmd(c.next_suggested_date_tehran)}
                </p>
              ) : null}
              {can(P.coursesManage) &&
              (c.status === "ACTIVE" || c.status === "PAUSED" || c.status === "REASSESSMENT_REQUIRED") ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  {c.status === "ACTIVE" ? (
                    <Button
                      variant="ghost"
                      disabled={blocked}
                      data-testid="course-pause"
                      onClick={() => void pauseOrResume(c, "PAUSED")}
                    >
                      توقف
                    </Button>
                  ) : c.status === "PAUSED" || c.status === "REASSESSMENT_REQUIRED" ? (
                    <Button
                      variant="ghost"
                      disabled={blocked}
                      data-testid="course-resume"
                      onClick={() => void pauseOrResume(c, "ACTIVE")}
                    >
                      ادامه
                    </Button>
                  ) : null}
                  {c.status === "ACTIVE" || c.status === "PAUSED" ? (
                    <>
                      <Button
                        variant="ghost"
                        disabled={blocked}
                        onClick={() => void pauseOrResume(c, "REASSESSMENT_REQUIRED")}
                        data-testid="course-reassess"
                      >
                        نیاز به بازنگری
                      </Button>
                      <Button
                        variant="danger"
                        disabled={blocked}
                        onClick={() => setTerminate(c)}
                        data-testid="course-terminate"
                      >
                        خاتمه
                      </Button>
                    </>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <ConfirmDialog open={!!terminate} title="خاتمه دوره درمان" tone="danger" confirmLabel="خاتمه دوره" busy={!!busyId} onCancel={() => { if (!busyId) setTerminate(null); }} onConfirm={() => { if (terminate) void pauseOrResume(terminate, "TERMINATED"); }} testId="course-terminate-confirm">
        این دوره خاتمه می‌یابد و یادآوری‌های باز آن متوقف می‌شوند. سوابق جلسات باقی می‌مانند.
      </ConfirmDialog>
    </section>
  );
}
