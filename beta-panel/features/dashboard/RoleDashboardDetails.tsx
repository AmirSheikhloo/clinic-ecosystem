"use client";

import Link from "next/link";
import { useState } from "react";
import { useSession } from "@/components/session/SessionProvider";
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
const APPT_LABEL:Record<string,string> = {CONFIRMED:"در انتظار",CHECKED_IN:"پذیرش‌شده",COMPLETED:"انجام‌شده",CANCELLED:"لغوشده",NO_SHOW:"عدم حضور"};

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
  const shifts = useApiQuery<{items:Shift[]}>(can(P.cashierShiftManage) ? "/api/v1/finance/shifts" : null,"بارگذاری شیفت ناموفق بود",refresh);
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
  const variance = shifts.data?.items.filter(s=>s.closed_at_utc && s.variance_irr !== null && Number(s.variance_irr)!==0).slice(0,3) ?? [];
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
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {management && summary?.new_patients != null ? <section className="ds-card p-4">
        <h2 className="ds-section-title">بیماران جدید امروز</h2>
        <p className="mt-2 text-xl font-bold tabular-nums">{formatCount(summary.new_patients)}</p>
      </section> : null}
      {summary?.future_waitlist ? <section className="ds-card p-4">
        <h2 className="ds-section-title">درخواست‌های باز لیست انتظار</h2>
        <div className="mt-2 flex items-center justify-between gap-2"><b>{formatCount(summary.future_waitlist.open_count)}</b><Link href="/waitlist" className="ds-btn ds-btn-ghost ds-btn-sm">لیست انتظار</Link></div>
      </section> : null}
      {summary?.finance ? <section className="ds-card p-4 space-y-2" data-testid="dashboard-financial-today">
        <h2 className="ds-section-title">گردش مالی امروز</h2>
        {summary.finance.department_scoped ? <p className="ds-hint">در بخش‌های مجاز شما</p> : null}
        <p>دریافت {formatToman(summary.finance.receipt_total_irr)} تومان</p><p>استرداد {formatToman(summary.finance.refund_total_irr)} تومان</p>
        {summary.finance.outstanding_irr != null ? <p data-testid="dashboard-outstanding">مانده مطالبات {BigInt(summary.finance.outstanding_irr).toLocaleString("en-US")} ریال</p> : null}
        {summary.finance.aged_30_irr && BigInt(summary.finance.aged_30_irr)>0 ? <p className="ds-hint" data-testid="dashboard-aged-receivables">
          ماندهٔ صورتحساب‌های ثبت‌شده از 30 روز پیش و بیشتر <bdi>{BigInt(summary.finance.aged_30_irr).toLocaleString("en-US")}</bdi> ریال
        </p> : null}
        <Link href="/finance" className="ds-btn ds-btn-ghost ds-btn-sm">امور مالی</Link>
        <Link href="/finance?report=receivables" className="ds-btn ds-btn-ghost ds-btn-sm">عمر مطالبات</Link>
      </section> : null}
      {shifts.data || shifts.error ? <section className="ds-card p-4 space-y-2">
        <h2 className="ds-section-title">صندوق‌ و مغایرت‌ها</h2>
        {shifts.error ? <Alert>{shifts.error.message}</Alert> : <>
          <p>شیفت فعال · {formatCount(active.length)}</p>
          {active.map(s=><p className="ds-hint" key={s.id}>{s.shift_label} · {s.department_name ?? "بدون بخش"}</p>)}
          {variance.map(s=><p className="text-sm" key={s.id}>{s.shift_label} · مغایرت {formatToman(Number(s.variance_irr))} تومان</p>)}
          <Link href="/finance" className="ds-btn ds-btn-ghost ds-btn-sm">مدیریت صندوق</Link>
        </>}
      </section> : null}
      {canSeeInventory ? <section className="ds-card p-4 space-y-2" data-testid="dashboard-stock-alerts">
        <h2 className="ds-section-title">هشدار موجودی</h2>
        {inventory.loading || expiration.loading ? <p role="status" className="ds-hint">در حال دریافت هشدارها…</p> : null}
        {inventory.error || expiration.error ? <Alert>{inventory.error?.message ?? expiration.error?.message}</Alert> : null}
        {inventory.data && !inventory.error ? <><p>{formatCount(low.length)} کالای کم‌موجود</p>
          {low.slice(0,3).map(i=><p className="ds-hint" key={i.id}>{i.item_name}</p>)}</> : null}
        {expiration.data && !expiration.error ? <>
          <p>{formatCount(expiration.data.expiry_alerts.soon)} بسته نزدیک به انقضا در 30 روز</p>
          <p>{formatCount(expiration.data.expiry_alerts.expired)} بستهٔ منقضی با موجودی</p>
        </> : null}
        <Link href="/ops#inventory-expiry-alerts" className="ds-btn ds-btn-ghost ds-btn-sm">هشدارهای انبار</Link>
      </section> : null}
      {showShareTotal || showPersonalShare ? <section className="ds-card p-4 space-y-2" data-testid="dashboard-recorded-shares">
        <h2 className="ds-section-title">{showPersonalShare ? "سهم ثبت‌شدهٔ من" : "سهم ثبت‌شدهٔ درمانگران"}</h2>
        {shares.loading ? <p role="status" className="ds-hint">در حال دریافت سهم ثبت‌شده…</p> : null}
        {shares.error ? <Alert>{shares.error.message}</Alert> : null}
        {shares.data && !shares.error ? shares.data.items.length ?
          <p>خالص سهم ثبت‌شده امروز · <b className="tabular-nums">{BigInt(shares.data.range_net_irr ?? "0").toLocaleString("en-US")} ریال</b></p>
          : <p className="ds-hint">امروز سهمی ثبت نشده است.</p> : null}
        <Link href="/finance/shares" className="ds-btn ds-btn-ghost ds-btn-sm">گزارش سهم</Link>
      </section> : null}
    </div>
    {summary?.departments?.length ? <section className="ds-card space-y-2 p-4" data-testid="dashboard-department-activity">
      <h2 className="ds-section-title">وضعیت امروز بخش‌ها</h2>
      <ul className="divide-y divide-[var(--ds-border)]">
        {summary.departments.map(department=><li key={department.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
          <span className="font-medium">{department.department_name}{department.is_active ? "" : " · غیرفعال"}</span>
          <span className="tabular-nums">{formatCount(department.scheduled)} نوبت · {formatCount(department.waiting)} پذیرش‌شده · {formatCount(department.completed)} انجام‌شده</span>
        </li>)}
      </ul>
    </section> : null}
    {management && summary?.finance && !summary.finance.department_scoped ? <div className="space-y-3">
      <SelectMenu label="بازه عملکرد" value={String(days)} onChange={v=>setDays(Number(v) as 1|7|30)}
        options={[{value:"1",label:"امروز"},{value:"7",label:"7 روز اخیر"},{value:"30",label:"30 روز اخیر"}]} />
      <FinancePerformance range={financePeriodBounds(today,days)}
        comparisonRange={financePeriodBounds(shiftTehranYmd(today,-days),days)} compact refresh={refresh} />
    </div> : null}
  </div>;
}
