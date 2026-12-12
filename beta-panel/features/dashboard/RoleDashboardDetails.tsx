"use client";

import Link from "next/link";
import { useId, useState, type ReactNode } from "react";
import { useSession } from "@/components/session/SessionProvider";
import { Icon } from "@/components/ui/Icon";
import type { IconName } from "@/components/ui/icon-paths";
import { Collapsible } from "@/components/ui/Collapsible";
import { Alert } from "@/components/feedback/Alert";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { P } from "@/lib/permissions";
import { buildQuery } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { formatJalaliFromTehranYmd, formatTehranTime } from "@/lib/format/jalali";
import { formatCount } from "@/lib/format/numbers";
import { formatToman } from "@/lib/format/money";
import { shiftTehranYmd } from "@/lib/tehran";
import { FinancePerformance } from "@/features/finance/FinancePerformance";
import { financePeriodBounds } from "@/features/finance/finance-period";
import type { OwnSchedule, Summary } from "./types";

type Shift = {id:string;shift_label:string;department_name:string|null;closed_at_utc:string|null;variance_irr:string|null};
type PatientHistory = {items:{appointment_id:string;status:string;service_name:string;scheduled_start_at_utc:string}[]};
type AssignedCourse = {id:string;patient_name:string;service_name:string;planned_sessions:number;completed_sessions:number;
  status:string;next_suggested_date:string|null;appointment_id:string;appointment_date:string};
const APPT_LABEL:Record<string,string> = {CONFIRMED:"در انتظار",COMPLETED:"انجام‌شده",CANCELLED:"لغوشده",NO_SHOW:"انجام‌نشده"};

export function RoleDashboardDetails({summary, management, schedule, today, refresh}: {
  summary:Summary|null;management:boolean;schedule:OwnSchedule|null;today:string;refresh:number;
}) {
  const {can} = useSession();
  const [days,setDays] = useState<1|7|30>(1);
  const [patientHistory, setPatientHistory] = useState<string|null>(null);
  const historyPatient = schedule?.items.find(row=>row.patient_id===patientHistory && row.can_view_history);
  const history = useApiQuery<PatientHistory>(historyPatient ? `/api/v1/patients/${historyPatient.patient_id}/appointments?limit=5` : null,
    "بارگذاری سوابق مراجعه ناموفق بود",refresh);
  const showAssignedCourses = can(P.practitionerClinicalView) && (!management || !!schedule?.assigned);
  const assignedCourses = useApiQuery<{items:AssignedCourse[]}>(showAssignedCourses
    ? "/api/v1/appointments/clinical-encounter/assigned-course-progress" : null,
    "بارگذاری پیشرفت دوره‌ها ناموفق بود",refresh);
  const shifts = useApiQuery<{items:Shift[];unresolved_discrepancies?:number}>(can(P.cashierShiftManage) ? "/api/v1/finance/shifts" : null,"بارگذاری شیفت ناموفق بود",refresh);
  const canSeeInventory = management && (can(P.inventoryView)||can(P.inventoryAdjust));
  const inventory = useApiQuery<{items:{id:string;item_name:string;low_stock:boolean}[]}>(
    canSeeInventory ? "/api/v1/ops/inventory/items" : null,
    "بارگذاری هشدار انبار ناموفق بود",refresh);
  const expiration = useApiQuery<{expiry_alerts:{soon:number;expired:number}}>(
    canSeeInventory ? "/api/v1/ops/inventory/lots?limit=1&expiry_days=30" : null,
    "بارگذاری هشدار انقضا ناموفق بود",refresh);
  const showShareTotal = management && can(P.practitionerShareReport);
  const showPersonalShare = !showShareTotal && !!schedule?.assigned && can(P.practitionerShareViewOwn);
  const day = financePeriodBounds(today,1);
  const shares = useApiQuery<{range_net_irr:string|null;items:unknown[]}>(
    day && (showShareTotal || showPersonalShare) ? "/api/v1/finance/practitioner-shares/recorded"+buildQuery({
      start_at_utc:day.start,end_at_utc:day.end,own:showPersonalShare,limit:1,
    }) : null,"بارگذاری سهم ثبت‌شده ناموفق بود",refresh);
  const low = inventory.data?.items.filter(item=>item.low_stock) ?? [];
  const active = shifts.data?.items.filter(s=>!s.closed_at_utc) ?? [];
  const recentClosedVariance = shifts.data?.items.filter(s => s.closed_at_utc !== null && s.variance_irr !== null && BigInt(s.variance_irr) !== BigInt(0)) ?? [];
  const showOperations = Boolean(summary?.new_patients != null && management || summary?.future_waitlist ||
    summary?.finance || can(P.cashierShiftManage) || canSeeInventory || showShareTotal || showPersonalShare || summary?.departments?.length);
  return <div className="space-y-4" data-testid="dashboard-role-details">
    {schedule?.assigned ? <section className="ds-card p-4 space-y-3" data-testid="dashboard-practitioner-schedule">
      <h2 className="ds-section-title">برنامه کاری من</h2>
      {schedule.items.length ? <ul className="divide-y divide-[var(--ds-border)]">
        {schedule.items.map(row=><li key={row.id} className="py-2 flex flex-wrap items-center gap-3 justify-between">
          <div><p className="font-medium">{row.patient_name || row.service_name}</p>
            <p className="ds-hint">{formatTehranTime(row.scheduled_start_at_utc)} · {row.service_name} · {APPT_LABEL[row.status] ?? row.status}</p></div>
          <div className="flex flex-wrap gap-2">
            {row.can_view_details ? <Link className="ds-btn ds-btn-sm ds-btn-navigation" href={`/appointments?date=${today}&open=${row.id}`}>جزئیات نوبت</Link> : null}
            {row.can_view_history && row.patient_id ? <button className="ds-btn ds-btn-sm ds-btn-ghost" type="button"
              aria-expanded={patientHistory===row.patient_id} onClick={()=>setPatientHistory(patientHistory===row.patient_id ? null : row.patient_id)}>سوابق مراجعه</button> : null}
            {schedule.can_view_full_profile && row.patient_id ? <Link className="ds-btn ds-btn-sm ds-btn-ghost" href={`/patients/${row.patient_id}`}>پرونده بیمار</Link> : null}
          </div>
        </li>)}
      </ul> : <p className="ds-hint">برای امروز نوبتی به شما اختصاص ندارد.</p>}
      {historyPatient ? <div className="space-y-2 border-t border-[var(--ds-border)] pt-3" data-testid="dashboard-practitioner-history">
        <h3 className="font-medium">سوابق مراجعهٔ {historyPatient.patient_name}</h3>
        {history.loading ? <p role="status" className="ds-hint">در حال دریافت سوابق…</p> : null}
        {history.error ? <Alert>{history.error.message}</Alert> : null}
        {history.data?.items.length === 0 ? <p className="ds-hint">سابقه‌ای در محدودهٔ دسترسی شما ثبت نشده است.</p> : null}
        {(history.data?.items ?? []).map(row=><p className="text-sm" key={row.appointment_id}>
          {row.service_name} · {APPT_LABEL[row.status] ?? row.status}
        </p>)}
      </div> : null}
    </section> : null}
    {showAssignedCourses ? <section className="ds-card p-4 space-y-3" data-testid="dashboard-assigned-course-progress">
      <h2 className="ds-section-title">پیشرفت دوره‌های مرتبط من</h2>
      {assignedCourses.loading ? <p className="ds-hint" role="status">در حال دریافت دوره‌ها…</p> : null}
      {assignedCourses.error ? <Alert>{assignedCourses.error.message}</Alert> : null}
      {assignedCourses.data?.items.length === 0 ? <p className="ds-hint">دورهٔ فعالی در محدودهٔ دسترسی شما ثبت نشده است.</p> : null}
      {(assignedCourses.data?.items ?? []).map(course=><div key={course.id} className="flex flex-wrap justify-between gap-2 border-b border-[var(--ds-border)] pb-2 last:border-0 last:pb-0">
        <div>
          <p className="font-medium">{course.patient_name} · {course.service_name}</p>
          <p className="ds-hint">{formatCount(course.completed_sessions)} از {formatCount(course.planned_sessions)} جلسه انجام شد
          {course.next_suggested_date ? ` · مراجعهٔ بعدی ${formatJalaliFromTehranYmd(course.next_suggested_date)}` : ""}</p>
        </div>
        {can(P.appointmentsDetails) ? <Link className="ds-btn ds-btn-sm ds-btn-navigation"
          href={`/appointments?view=day&date=${course.appointment_date}&open=${course.appointment_id}`}>نوبت مرتبط</Link> : null}
      </div>)}
    </section> : null}
    {showOperations ? <section className="space-y-3" aria-label="خلاصه عملیات امروز">
    <h2 className="ds-section-title">خلاصه عملیات امروز</h2>
    <div className="ds-operation-grid">
      {management && summary?.new_patients != null ? (
        <OperationalCard title="بیماران جدید امروز" icon="user" tone="blue">
          <strong className="ds-operation-number">{formatCount(summary.new_patients)}</strong>
        </OperationalCard>
      ) : null}
      {summary?.future_waitlist ? (
        <OperationalCard title="لیست انتظار" icon="calendarClock" tone="blue"
          action={<Link href="/waitlist" className="ds-btn ds-btn-ghost ds-btn-sm">مشاهدهٔ لیست انتظار</Link>}>
          <p><strong className="ds-operation-number">{formatCount(summary.future_waitlist.open_count)}</strong> درخواست باز</p>
        </OperationalCard>
      ) : null}
      {summary?.finance ? (
        <OperationalCard title="گردش مالی امروز" icon="banknote" tone="green" testId="dashboard-financial-today"
          action={<>
            <Link href="/finance" className="ds-btn ds-btn-ghost ds-btn-sm">امور مالی</Link>
            {summary.finance.outstanding_irr != null ? <Link href="/finance?report=receivables" className="ds-btn ds-btn-ghost ds-btn-sm">عمر مطالبات</Link> : null}
          </>}
          details={<dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt className="ds-hint">دریافت امروز</dt><dd><Money amount={summary.finance.receipt_total_irr} /></dd></div>
            <div><dt className="ds-hint">بازپرداخت امروز</dt><dd><Money amount={summary.finance.refund_total_irr} /></dd></div>
            {summary.finance.aged_30_irr && BigInt(summary.finance.aged_30_irr) > 0 ? <div className="col-span-2" data-testid="dashboard-aged-receivables">
              <dt className="ds-hint">ماندهٔ صورتحساب‌های 30 روزه و قدیمی‌تر</dt>
              <dd><Money amount={summary.finance.aged_30_irr} /></dd>
            </div> : null}
          </dl>}>
          <strong className="ds-operation-number"><Money amount={summary.finance.net_collected_irr} /></strong>
          <p className="ds-hint">خالص دریافت امروز{summary.finance.department_scoped ? " در بخش‌های مجاز" : ""}</p>
          {summary.finance.outstanding_irr != null ? <p className="mt-2 text-sm" data-testid="dashboard-outstanding">
            <span className="ds-hint">کل مطالبات</span> · <Money amount={summary.finance.outstanding_irr} />
          </p> : null}
        </OperationalCard>
      ) : null}
      {can(P.cashierShiftManage) ? (
        <OperationalCard title="شیفت‌های صندوق" icon="wallet" tone="teal" testId="dashboard-cashier-shifts"
          action={<Link href="/finance#cashier-shifts" className="ds-btn ds-btn-ghost ds-btn-sm">مدیریت صندوق</Link>}
          details={active.length || recentClosedVariance.length ? (
            <ul className="space-y-1 text-sm">
              {active.map(shift => <li key={shift.id}>{shift.shift_label} · {shift.department_name ?? "بدون بخش"}</li>)}
              {recentClosedVariance.slice(0, 3).map(shift => (
                <li key={shift.id}>{shift.shift_label} · مغایرت زمان بستن <Money amount={shift.variance_irr ?? 0} /></li>
              ))}
            </ul>
          ) : undefined}>
          {shifts.loading ? <p role="status" className="ds-hint">در حال دریافت وضعیت صندوق…</p> : null}
          {shifts.error ? <Alert>{shifts.error.message}</Alert> : null}
          {shifts.data ? <>
            <p><strong className="ds-operation-number">{formatCount(active.length)}</strong> شیفت فعال</p>
            {shifts.data.unresolved_discrepancies !== undefined ? <p className="ds-hint" data-testid="dashboard-unresolved-shift-discrepancies">
              {formatCount(shifts.data.unresolved_discrepancies)} مغایرت در دست پیگیری
            </p> : null}
          </> : null}
        </OperationalCard>
      ) : null}
      {canSeeInventory ? (
        <OperationalCard title="هشدار موجودی" icon="alert" tone="amber" testId="dashboard-stock-alerts"
          action={<Link href="/ops#inventory-expiry-alerts" className="ds-btn ds-btn-ghost ds-btn-sm">هشدارهای انبار</Link>}
          details={low.length || expiration.data ? <ul className="space-y-1 text-sm">
            {low.slice(0,3).map(item => <li key={item.id}>{item.item_name}</li>)}
            {expiration.data ? <>
              <li>{formatCount(expiration.data.expiry_alerts.soon)} بسته نزدیک به انقضا در 30 روز</li>
              <li>{formatCount(expiration.data.expiry_alerts.expired)} بستهٔ منقضی با موجودی</li>
            </> : null}
          </ul> : undefined}>
          {inventory.loading || expiration.loading ? <p role="status" className="ds-hint">در حال دریافت هشدارها…</p> : null}
          {inventory.error || expiration.error ? <Alert>{inventory.error?.message ?? expiration.error?.message}</Alert> : null}
          {inventory.data && !inventory.error ? <p><strong className="ds-operation-number">{formatCount(low.length)}</strong> کالای کم‌موجود</p> : null}
        </OperationalCard>
      ) : null}
      {showShareTotal || showPersonalShare ? (
        <OperationalCard title={showPersonalShare ? "سهم ثبت‌شدهٔ من" : "سهم ثبت‌شدهٔ درمانگران"}
          icon="percent" tone="purple" testId="dashboard-recorded-shares"
          action={<Link href="/finance/shares" className="ds-btn ds-btn-ghost ds-btn-sm">گزارش سهم</Link>}>
          {shares.loading ? <p role="status" className="ds-hint">در حال دریافت سهم ثبت‌شده…</p> : null}
          {shares.error ? <Alert>{shares.error.message}</Alert> : null}
          {shares.data ? shares.data.items.length ? <>
            <strong className="ds-operation-number"><Money amount={shares.data.range_net_irr ?? 0} /></strong>
            <p className="ds-hint">خالص سهم ثبت‌شدهٔ امروز</p>
          </> : <p className="ds-hint">امروز سهمی ثبت نشده است.</p> : null}
        </OperationalCard>
      ) : null}
    </div>
    {summary?.departments?.length ? <DepartmentActivity rows={summary.departments} /> : null}
    </section> : null}
    {management && summary?.finance && !summary.finance.department_scoped ? <div className="space-y-3">
      <SelectMenu label="بازه عملکرد" value={String(days)} onChange={v=>setDays(Number(v) as 1|7|30)}
        options={[{value:"1",label:"امروز"},{value:"7",label:"7 روز اخیر"},{value:"30",label:"30 روز اخیر"}]} />
      <FinancePerformance range={financePeriodBounds(today,days)}
        comparisonRange={financePeriodBounds(shiftTehranYmd(today,-days),days)} compact refresh={refresh} />
    </div> : null}
  </div>;
}


function Money({ amount }: { amount: number | string }) {
  return <span className="tabular-nums"><bdi dir="ltr">{formatToman(amount)}</bdi> تومان</span>;
}

function OperationalCard({ title, icon, tone, children, action, details, testId }: {
  title: string; icon: IconName; tone: string; children: ReactNode;
  action?: ReactNode; details?: ReactNode; testId?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  return (
    <section className="ds-card ds-operation-card" data-testid={testId}>
      <header className="ds-operation-heading">
        <span className="ds-menu-icon" data-tone={tone}><Icon name={icon} size="sm" /></span>
        <h3 className="ds-section-title">{title}</h3>
      </header>
      <div className="ds-operation-value">{children}</div>
      {action || details ? <footer className="ds-operation-actions">
        {action}
        {details ? <button type="button" className="ds-btn ds-btn-ghost ds-btn-sm"
          aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(!expanded)}>
          جزئیات <Icon name={expanded ? "chevronUp" : "chevronDown"} size="sm" />
        </button> : null}
      </footer> : null}
      {details ? <Collapsible open={expanded} id={detailsId} label={title}>
        <div className="border-t border-[var(--ds-border)] pt-2">{details}</div>
      </Collapsible> : null}
    </section>
  );
}

function DepartmentActivity({ rows }: { rows: NonNullable<Summary["departments"]> }) {
  const fields = [
    ["scheduled", "کل نوبت‌ها"], ["scheduled_open", "باز"], ["completed", "انجام‌شده"],
    ["cancelled", "لغوشده"], ["not_performed", "انجام‌نشده"],
  ] as const;
  return <section className="ds-card space-y-3 p-4" data-testid="dashboard-department-activity">
    <h2 className="ds-section-title" id="department-activity-title">وضعیت امروز بخش‌ها</h2>
    <div className="max-w-full overflow-x-auto">
      <table className="ds-department-table" aria-labelledby="department-activity-title">
        <thead><tr>
          <th scope="col">بخش</th>
          {fields.map(([key, label]) => <th key={key} scope="col">{label}</th>)}
          <th scope="col">نسبت انجام نوبت</th>
        </tr></thead>
        <tbody>{rows.map(row => {
          const scheduled = row.scheduled_open + row.completed + row.cancelled + row.not_performed;
          const percent = scheduled ? Math.round(100 * row.completed / scheduled) : null;
          return <tr key={row.id}>
            <th scope="row">{row.department_name}{row.is_active ? "" : " · غیرفعال"}</th>
            {fields.map(([key]) => <td key={key}>{formatCount(row[key])}</td>)}
            <td>{percent === null ? <span aria-label="نوبتی برای محاسبه وجود ندارد">—</span> : <span className="ds-department-progress">
              <span className="ds-department-progress-track" role="progressbar"
                aria-valuemin={0} aria-valuenow={row.completed} aria-valuemax={scheduled}
                aria-label={`${row.department_name}، ${formatCount(row.completed)} انجام‌شده از ${formatCount(scheduled)} نوبت`}>
                <span className="ds-department-progress-fill" style={{ inlineSize: `${100 * row.completed / scheduled}%` }} />
              </span>
              <span dir="ltr">{formatCount(percent)}%</span>
            </span>}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  </section>;
}
