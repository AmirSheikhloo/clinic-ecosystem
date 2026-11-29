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
  const [planned, setPlanned] = useState(4);
  const [intervalValue, setIntervalValue] = useState(1);
  const [enrolling, setEnrolling] = useState(false);
  const allowed = can(P.coursesView) || can(P.coursesManage);
  const query = useApiQuery<CourseList>(
    status === "ready" && allowed ? `/api/v1/courses/patients/${patientId}` : null,
    "بارگذاری دوره‌های درمان ناموفق بود",
    refresh,
  );
  const services = useApiQuery<{ items?: Array<{ id: string; service_name: string }> } | Array<{ id: string; service_name: string }>>(
    status === "ready" && can(P.coursesManage) && showEnroll ? "/api/v1/catalog/services" : null,
    "بارگذاری خدمات ناموفق بود",
  );
  const serviceOptions = useMemo(() => {
    const raw = services.data;
    const items = Array.isArray(raw) ? raw : (raw?.items ?? []);
    return items.map((s) => ({ value: s.id, label: s.service_name }));
  }, [services.data]);

  if (!allowed) return null;

  async function pauseOrResume(
    course: CourseRow,
    next: "PAUSED" | "ACTIVE" | "TERMINATED" | "REASSESSMENT_REQUIRED",
  ) {
    if (!can(P.coursesManage) || busyId) return;
    setBusyId(course.id);
    setError(null);
    const result = await apiJson(`/api/v1/courses/${course.id}/lifecycle`, {
      method: "POST",
      version: course.aggregate_version,
      body: { status: next },
      fallbackMessage: "تغییر وضعیت دوره ناموفق بود",
    });
    setBusyId(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setRefresh((v) => v + 1);
  }

  async function enroll(event: FormEvent) {
    event.preventDefault();
    if (!can(P.coursesManage) || enrolling) return;
    if (!serviceId) {
      setError("انتخاب خدمت الزامی است");
      return;
    }
    setEnrolling(true);
    setError(null);
    const result = await apiJson("/api/v1/courses/enroll", {
      method: "POST",
      body: {
        patient_id: patientId,
        service_id: serviceId,
        planned_sessions: planned,
        interval_kind: "JALALI_CALENDAR_MONTH",
        interval_value: intervalValue,
        reminder_lead_days: 2,
        prepaid_entitlement_enabled: false,
      },
      fallbackMessage: "ثبت دوره ناموفق بود",
    });
    setEnrolling(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setShowEnroll(false);
    setServiceId("");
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
      {error ? <Alert>{error}</Alert> : null}
      {query.error ? <Alert>{query.error.message}</Alert> : null}
      {showEnroll && can(P.coursesManage) ? (
        <form className="ds-card space-y-3 p-4" onSubmit={(e) => void enroll(e)} data-testid="courses-enroll-form">
          <SearchableCombobox
            label="خدمت دوره"
            options={serviceOptions}
            value={serviceId}
            onChange={setServiceId}
            testId="courses-enroll-service"
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm">
              تعداد جلسات برنامه‌ریزی‌شده
              <input
                type="number"
                className="ds-input mt-1"
                min={1}
                max={100}
                value={planned}
                onChange={(e) => setPlanned(Math.min(100, Math.max(1, Number(e.target.value) || 1)))}
                data-testid="courses-enroll-planned"
              />
            </label>
            <label className="text-sm">
              فاصله (ماه جلالی)
              <input
                type="number"
                className="ds-input mt-1"
                min={1}
                max={24}
                value={intervalValue}
                onChange={(e) => setIntervalValue(Math.min(24, Math.max(1, Number(e.target.value) || 1)))}
                data-testid="courses-enroll-interval"
              />
            </label>
          </div>
          <Button
            type="submit"
            loading={enrolling}
            disabled={enrolling || !serviceId}
            title={!serviceId ? "انتخاب خدمت دوره الزامی است" : undefined}
            data-testid="courses-enroll-submit"
          >
            ثبت دوره پرداخت-هر-جلسه
          </Button>
        </form>
      ) : null}
      {!query.loading && (query.data?.items.length ?? 0) === 0 && !showEnroll ? (
        <EmptyState
          title="دوره‌ای ثبت نشده"
          description={can(P.coursesManage) ? "با «ثبت دوره» دورهٔ پرداخت-هر-جلسه بسازید." : "دوره‌ای برای این بیمار ثبت نشده است."}
        />
      ) : (query.data?.items.length ?? 0) > 0 ? (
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
              {c.next_suggested_date_tehran ? (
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
                      disabled={busyId === c.id}
                      onClick={() => void pauseOrResume(c, "PAUSED")}
                    >
                      توقف
                    </Button>
                  ) : c.status === "PAUSED" || c.status === "REASSESSMENT_REQUIRED" ? (
                    <Button
                      variant="ghost"
                      disabled={busyId === c.id}
                      onClick={() => void pauseOrResume(c, "ACTIVE")}
                    >
                      ادامه
                    </Button>
                  ) : null}
                  {c.status === "ACTIVE" || c.status === "PAUSED" ? (
                    <>
                      <Button
                        variant="ghost"
                        disabled={busyId === c.id}
                        onClick={() => void pauseOrResume(c, "REASSESSMENT_REQUIRED")}
                        data-testid="course-reassess"
                      >
                        نیاز به بازنگری
                      </Button>
                      <Button
                        variant="danger"
                        disabled={busyId === c.id}
                        onClick={() => void pauseOrResume(c, "TERMINATED")}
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
    </section>
  );
}
