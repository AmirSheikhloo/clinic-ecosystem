"use client";

/**
 * Patient dossier hook for pay-per-session treatment courses (Task 34 R2 §9).
 * Prepaid entitlement remains disabled; UI never offers package redemption.
 */
import Link from "next/link";
import {Dialog} from "@/components/ui/Dialog";
import { CourseSessionsDialog } from "./CourseSessionsDialog";
import { Alert } from "@/components/feedback/Alert";
import { EmptyState } from "@/components/feedback/EmptyState";
import { useSession } from "@/components/session/SessionProvider";
import { Button } from "@/components/ui/Button";
import { apiJson } from "@/lib/api";
import { formatJalaliFromTehranYmd } from "@/lib/format/jalali";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { FormEvent, useMemo, useRef, useState } from "react";
import { StatusBadge } from "@/components/ui/StatusBadge";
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
  booked: number;
  deducted: number;
  number: string;
  valid_through: string|null;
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
  can_manage: boolean;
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

export function PatientCoursesPanel({ patientId, patientActive }: { patientId: string; patientActive: boolean }) {
  const { can, status } = useSession();
  const [refresh, setRefresh] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const mutationLock = useRef(false);
  const [filterService, filterByService]=useState("");
  const [courseFilter, setCourseFilter] = useState("ALL");
  const [error, setError] = useState<string | null>(null);
  const [showEnroll, setShowEnroll] = useState(false);
  const [serviceId, setServiceId] = useState("");
  const [policy, setPolicy] = useState<CoursePolicy>({ planned_sessions: 4, interval_kind: "JALALI_CALENDAR_MONTH", interval_value: 1, reminder_lead_days: 2 });
  const [versionId, setVersionId] = useState("");
  const [sessionCourse, setSessionCourse] = useState<CourseRow | null>(null);
  const [terminate, setTerminate] = useState<CourseRow | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const intent = useIdempotencyKey();
  const [enrolling, setEnrolling] = useState(false);
  const allowed = can(P.coursesView) || can(P.coursesManage);
  const canEnroll = can(P.coursesManage) && can(P.catalogServicesRead);
  const query = useApiQuery<CourseList>(
    status === "ready" && allowed ? `/api/v1/courses/patients/${patientId}` : null,
    "بارگذاری دوره‌های درمان ناموفق بود",
    refresh,
  );
  const services = useApiQuery<{ items?: Array<{ id: string; service_name: string; is_active?: boolean }> } | Array<{ id: string; service_name: string; is_active?: boolean }>>(
    status === "ready" && canEnroll && showEnroll ? "/api/v1/catalog/services" : null,
    "بارگذاری خدمات ناموفق بود",
  );
  const serviceOptions = useMemo(() => {
    const raw = services.data;
    const items = Array.isArray(raw) ? raw : (raw?.items ?? []);
    return items.filter((s) => s.is_active !== false).map((s) => ({ value: s.id, label: s.service_name }));
  }, [services.data]);

  const templates = useApiQuery<TemplateList>(status === "ready" && canEnroll && showEnroll ? "/api/v1/courses/templates" : null, "بارگذاری قالب دوره ناموفق بود");
  const eligible = (templates.data?.items ?? []).filter((t) => t.is_active && t.can_manage && t.template_version_id && t.billing_mode === "PAY_PER_SESSION" && t.scheduling_mode === "ROLLING" && t.planned_sessions !== null && t.interval_value !== null && t.reminder_lead_days !== null && (t.interval_kind === "JALALI_CALENDAR_MONTH" || t.interval_kind === "FIXED_DAYS") && t.service_id === serviceId);
  const blocked = !!busyId || enrolling || query.loading || query.refreshing || !!query.error;
  const [terminationReason,setTerminationReason]=useState("");
  if (!allowed) return null;

  async function pauseOrResume(
    course: CourseRow,
    next: "PAUSED" | "ACTIVE" | "TERMINATED" | "REASSESSMENT_REQUIRED",
  ) {
    if (!can(P.coursesManage) || !course.can_manage || blocked || mutationLock.current) return;
    mutationLock.current = true;
    setBusyId(course.id);
    setError(null);
    setMessage(null);
    const result = await apiJson(`/api/v1/courses/${course.id}/lifecycle`, {
      method: "POST",
      version: course.aggregate_version,
      body: { status: next, reason: next==="TERMINATED"?terminationReason.trim():undefined },
      fallbackMessage: "تغییر وضعیت دوره ناموفق بود",
    });
    mutationLock.current = false;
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
    if (!canEnroll || blocked || mutationLock.current || services.loading || services.refreshing || services.error) return;
    if (!serviceId) {
      setError("انتخاب خدمت الزامی است");
      return;
    }
    if (!validCoursePolicy(policy) || (versionId && !eligible.some((t) => t.template_version_id === versionId))) {
      setError("اطلاعات دوره یا نسخه قالب معتبر نیست");
      return;
    }
    mutationLock.current = true;
    setEnrolling(true);
    setError(null);
    setMessage(null);
    const body = { patient_id: patientId, service_id: serviceId, ...policy, template_version_id: versionId || null, prepaid_entitlement_enabled: false };
    let key: string;
    try { key = intent.keyFor(body); } catch { mutationLock.current = false; setEnrolling(false); setError("شناسه یکتای درخواست ساخته نشد."); return; }
    const result = await apiJson("/api/v1/courses/enroll", {
      method: "POST",
      idempotencyKey: key,
      body,
      fallbackMessage: "ثبت دوره ناموفق بود",
    });
    mutationLock.current = false;
    setEnrolling(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    intent.reset();
    setShowEnroll(false);
    setServiceId("");
    setVersionId("");
    setPolicy({ planned_sessions: 4, interval_kind: "JALALI_CALENDAR_MONTH", interval_value: 1, reminder_lead_days: 2 });
    setCourseFilter("ALL");
    setMessage("دوره ثبت شد");
    setRefresh((v) => v + 1);
  }

  return (
    <section className="space-y-3" data-testid="patient-courses-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="ds-section-title">دوره‌های درمان (پرداخت هر جلسه)</h2>
        <div className="flex flex-wrap gap-2">
          {canEnroll ? (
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
          <Button variant="ghost" icon="refresh" disabled={blocked} onClick={() => setRefresh((v) => v + 1)}>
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
      {can(P.coursesManage) && !canEnroll ? <p className="ds-hint">برای ثبت دوره، مجوز مشاهده خدمات لازم است.</p> : null}
      {showEnroll && canEnroll ? (
        <form className="ds-card space-y-3 p-4" onSubmit={(e) => void enroll(e)} data-testid="courses-enroll-form">
          <SearchableCombobox
            label="خدمت دوره"
            options={serviceOptions}
            disabled={enrolling || services.loading || services.refreshing || !!services.error}
            value={serviceId}
            onChange={(id) => { setServiceId(id); setVersionId(""); }}
            testId="courses-enroll-service"
          />
          {services.error ? <><Alert>{services.error.message}</Alert><Button variant="ghost" onClick={services.reload}>تلاش دوباره</Button></> : null}
          {templates.error ? <Alert>{templates.error.message}؛ ثبت دستی همچنان ممکن است.</Alert> : null}
          <SelectField label="قالب دوره (اختیاری)" value={versionId} disabled={enrolling || templates.loading || templates.refreshing || !!templates.error || !serviceId} data-testid="courses-enroll-template"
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
          <CoursePolicyFields value={policy} onChange={setPolicy} disabled={enrolling || !!versionId} prefix="courses-enroll" />
          {versionId ? <p className="ds-hint">تنظیمات این نسخه ثابت است؛ برای تنظیم دلخواه، ثبت دستی را انتخاب کنید.</p> : null}
          <Button
            type="submit"
            loading={enrolling}
            disabled={blocked || !serviceId || services.loading || services.refreshing || !!services.error || !validCoursePolicy(policy) || (!!versionId && !eligible.some(t => t.template_version_id === versionId))}
            title={!serviceId ? "انتخاب خدمت دوره الزامی است" : undefined}
            data-testid="courses-enroll-submit"
          >
            ثبت دوره پرداخت-هر-جلسه
          </Button>
        </form>
      ) : null}
      {query.data && !query.error && query.data.items.length>0 && <label className="ds-field-label">فیلتر خدمت
       <select className="ds-input" value={filterService} onChange={e=>filterByService(e.target.value)}>
        <option value="">همه خدمات</option>
        {Array.from(new Map(query.data.items.map(c=>[c.service_id,c.service_name]))).map(([id,name])=><option key={id} value={id}>{name||"خدمت دوره"}</option>)}
       </select>
      </label>}
      {query.data && !query.error && query.data.items.length > 0 ? <div className="flex flex-wrap gap-2" role="group" aria-label="فیلتر دوره درمان">{["ALL", "ACTIVE", "PAUSED", "REASSESSMENT_REQUIRED", "COMPLETED", "TERMINATED"].map(value => <Button key={value} size="sm" variant={courseFilter === value ? "primary" : "subtle"} aria-pressed={courseFilter === value} onClick={() => setCourseFilter(value)} data-testid={`course-filter-${value}`}>{value === "ALL" ? "همه" : STATUS_FA[value]} · {query.data!.items.filter(c => (!filterService||filterService===c.service_id)&&(value === "ALL" || c.status === value)).length}</Button>)}</div> : null}
      {query.data && !query.error && courseFilter !== "ALL" && !query.data.items.some(c => (!filterService||filterService===c.service_id)&&c.status === courseFilter) ? <EmptyState title="دوره‌ای در این وضعیت نیست" /> : null}
      {!query.loading && !query.error && query.data && query.data.items.length === 0 && !showEnroll ? (
        <EmptyState
          title="دوره‌ای ثبت نشده"
          description={can(P.coursesManage) ? "با «ثبت دوره» دورهٔ پرداخت-هر-جلسه بسازید." : "دوره‌ای برای این بیمار ثبت نشده است."}
        />
      ) : !query.error && (query.data?.items.length ?? 0) > 0 ? (
        <ul className="space-y-2">
          {(query.data?.items ?? []).filter(c => (!filterService||filterService===c.service_id)&&(courseFilter === "ALL" || c.status === courseFilter)).map((c) => (
            <li key={c.id} className="ds-card px-4 py-3 text-sm" data-testid="patient-course-row">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium">
                  {c.service_name?.trim() || "خدمت دوره"}
                  <span className="ms-2 tabular-nums text-[var(--ds-text-muted)]">
                    {c.completed_session_count}/{c.planned_sessions} جلسه
                  </span>
                </span>
                <StatusBadge tone={c.status === "ACTIVE" || c.status === "COMPLETED" ? "ok" : c.status === "TERMINATED" ? "danger" : "warn"}>{STATUS_FA[c.status] ?? "نامشخص"}</StatusBadge>
              </div>
              <p>دوره {c.number} · {c.booked} رزروشده · {c.deducted} کسرشده · {Math.max(0,c.planned_sessions-c.completed_session_count-c.booked-c.deducted)} قابل نوبت‌دهی {c.valid_through&&<> · معتبر تا {formatJalaliFromTehranYmd(c.valid_through)}</>}</p>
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
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" variant="subtle" disabled={blocked} onClick={() => setSessionCourse(c)}
                  data-testid="course-sessions-open">جلسات دوره</Button>
                {c.status === "ACTIVE" && c.next_suggested_date_tehran && patientActive && can(P.appointmentsSchedule) ?
                  <Link href={`/desk?patient=${encodeURIComponent(patientId)}&service=${encodeURIComponent(c.service_id)}`}
                    className="ds-btn ds-btn-ghost" data-testid="course-book-next">رزرو مراجعه بعدی</Link> : null}
              </div>
              {can(P.coursesManage) && c.can_manage &&
              (c.status === "ACTIVE" || c.status === "PAUSED" || c.status === "REASSESSMENT_REQUIRED") ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  {c.billing_mode==="PAY_PER_SESSION"&&<Agreement key={c.id+":"+c.aggregate_version} course={c} disabled={blocked} reload={()=>setRefresh(v=>v+1)}/>}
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
                    </>
                  ) : null}
                  <Button variant="danger" disabled={blocked} onClick={() => setTerminate(c)} data-testid="course-terminate">خاتمه</Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {sessionCourse ? <CourseSessionsDialog key={sessionCourse.id} courseId={sessionCourse.id}
        serviceName={sessionCourse.service_name || "خدمت دوره"} canManageTeam={sessionCourse.can_manage}
        onClose={() => setSessionCourse(null)}
        onRecorded={() => setRefresh(value => value + 1)} /> : null}
      <ConfirmDialog open={!!terminate} title="خاتمه دوره درمان" tone="danger" confirmLabel="خاتمه دوره" confirmDisabled={!terminationReason.trim()} busy={!!busyId} onCancel={() => { if (!busyId) {setTerminate(null);setTerminationReason("");} }} onConfirm={() => { if (terminate) {void pauseOrResume(terminate, "TERMINATED");setTerminationReason("");} }} testId="course-terminate-confirm">
        این دوره خاتمه می‌یابد و یادآوری‌های باز آن متوقف می‌شوند. سوابق جلسات باقی می‌مانند.
        <label className="block mt-4">علت خاتمه دوره<textarea required className="ds-input mt-2" maxLength={200} value={terminationReason} onChange={e=>setTerminationReason(e.target.value)}/></label>
      </ConfirmDialog>
    </section>
  );
}

function Agreement({course,disabled,reload}:{course:CourseRow;disabled:boolean;reload:()=>void}){
 const [open,show]=useState(false);
 const [count,setCount]=useState(course.planned_sessions);
 const [days,extend]=useState(0);
 const [reason,setReason]=useState("");
 const [busy,setBusy]=useState(false);
 const [error,fail]=useState("");
 const {keyFor}=useIdempotencyKey();
 const minimum=Math.max(1,course.completed_session_count+course.booked+course.deducted);
 return <><Button variant="ghost" disabled={disabled} onClick={()=>show(true)}>تعداد و اعتبار دوره</Button>
  <Dialog open={open} title={"اصلاح دوره "+course.number} onClose={()=>{if(!busy)show(false);}}>
    <form className="space-y-3" onSubmit={async e=>{
      e.preventDefault();if(busy||disabled)return;
      const body={planned_sessions:count,extension_days:days,reason};
      setBusy(true);fail("");
      try{
        const result=await apiJson("/api/v1/courses/"+course.id+"/agreement",{method:"PUT",body,version:course.aggregate_version,idempotencyKey:keyFor(JSON.stringify([course.id,course.aggregate_version,body]))});
        if(result.ok){show(false);reload();}
        else if(result.status===412){show(false);reload();}
        else fail(result.status===409?"ابتدا وضعیت جلسات تعهدشده را بررسی کنید.":result.message);
      }finally{setBusy(false);}
    }}>
     <label>تعداد جلسات<input type="number" min={minimum} max={100} required className="ds-input" value={count||""} onChange={e=>setCount(+e.target.value)}/></label>
     {course.valid_through&&<label>تعداد روز تمدید<input type="number" min={0} max={3650} className="ds-input" value={days} onChange={e=>extend(+e.target.value)}/></label>}
     <label>دلیل تغییر<select className="ds-input" required value={reason} onChange={e=>setReason(e.target.value)}>
       <option value="">انتخاب دلیل</option><option value="PATIENT_REQUEST">درخواست بیمار</option><option value="PROVIDER_REVIEW">بازبینی درمانگر</option><option value="ENTRY_CORRECTION">اصلاح ثبت</option>
     </select></label>
     {error&&<p role="alert">{error}</p>}
     <Button type="submit" loading={busy} disabled={disabled||(!days&&count===course.planned_sessions)}>ثبت تغییرات</Button>
    </form>
  </Dialog></>;
}
