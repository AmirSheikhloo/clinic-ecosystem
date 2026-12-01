"use client";

import Link from "next/link";
import { useState } from "react";
import { useSession } from "@/components/session/SessionProvider";
import { Alert } from "@/components/feedback/Alert";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { buildQuery } from "@/lib/api";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { formatTehranTime } from "@/lib/format/jalali";
import { formatCount } from "@/lib/format/numbers";
import { formatToman } from "@/lib/format/money";
import { shiftTehranYmd } from "@/lib/tehran";
import { FinancePerformance } from "@/features/finance/FinancePerformance";
import { financePeriodBounds } from "@/features/finance/finance-period";
import type { Summary } from "./types";

type Bounds = {start:string;end:string};
type Shift = {id:string;shift_label:string;department_name:string|null;closed_at_utc:string|null;variance_irr:string|null};
const APPT_LABEL:Record<string,string> = {CONFIRMED:"در انتظار",CHECKED_IN:"پذیرش‌شده",COMPLETED:"انجام‌شده",CANCELLED:"لغوشده",NO_SHOW:"عدم حضور"};

export function RoleDashboardDetails({summary, management, bounds, today, refresh}: {
  summary:Summary|null;management:boolean;bounds:Bounds;today:string;refresh:number;
}) {
  const {can} = useSession();
  const [days,setDays] = useState<1|7|30>(1);
  const own = useApiQuery<{assigned:boolean;items:{id:string;scheduled_start_at_utc:string;status:string;service_name:string}[]}>(
    can(P.appointmentsList) ? "/api/v1/dashboard/my-schedule" + buildQuery({start_at_utc:bounds.start,end_at_utc:bounds.end}) : null,
    "بارگذاری برنامه درمانگر ناموفق بود",refresh);
  const shifts = useApiQuery<{items:Shift[]}>(can(P.cashierShiftManage) ? "/api/v1/finance/shifts" : null,"بارگذاری شیفت ناموفق بود",refresh);
  const inventory = useApiQuery<{items:{id:string;item_name:string;low_stock:boolean}[]}>(
    management && (can(P.inventoryView)||can(P.inventoryAdjust)) ? "/api/v1/ops/inventory/items" : null,
    "بارگذاری هشدار انبار ناموفق بود",refresh);
  const low = inventory.data?.items.filter(item=>item.low_stock) ?? [];
  const active = shifts.data?.items.filter(s=>!s.closed_at_utc) ?? [];
  const variance = shifts.data?.items.filter(s=>s.closed_at_utc && s.variance_irr !== null && Number(s.variance_irr)!==0).slice(0,3) ?? [];
  return <div className="space-y-4" data-testid="dashboard-role-details">
    {own.data?.assigned ? <section className="ds-card p-4 space-y-3">
      <h2 className="ds-section-title">برنامه کاری من</h2>
      {own.data.items.length ? <ul className="divide-y divide-[var(--ds-border)]">
        {own.data.items.map(row=><li key={row.id} className="py-2 flex flex-wrap gap-3 justify-between">
          <span>{formatTehranTime(row.scheduled_start_at_utc)} · {row.service_name}</span>
          <span>{APPT_LABEL[row.status] ?? row.status}</span>
        </li>)}
      </ul> : <p className="ds-hint">برای امروز نوبتی به شما اختصاص ندارد.</p>}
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
        <p>دریافت {formatToman(summary.finance.receipt_total_irr)} تومان</p><p>استرداد {formatToman(summary.finance.refund_total_irr)} تومان</p>
        <Link href="/finance" className="ds-btn ds-btn-ghost ds-btn-sm">امور مالی</Link>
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
      {inventory.data || inventory.error ? <section className="ds-card p-4 space-y-2">
        <h2 className="ds-section-title">هشدار موجودی</h2>
        {inventory.error ? <Alert>{inventory.error.message}</Alert> : <><p>{formatCount(low.length)} کالای کم‌موجود</p>
          {low.slice(0,3).map(i=><p className="ds-hint" key={i.id}>{i.item_name}</p>)}</>}
      </section> : null}
    </div>
    {management && summary?.finance ? <div className="space-y-3">
      <SelectMenu label="بازه عملکرد" value={String(days)} onChange={v=>setDays(Number(v) as 1|7|30)}
        options={[{value:"1",label:"امروز"},{value:"7",label:"7 روز اخیر"},{value:"30",label:"30 روز اخیر"}]} />
      <FinancePerformance range={financePeriodBounds(today,days)}
        comparisonRange={financePeriodBounds(shiftTehranYmd(today,-days),days)} compact refresh={refresh} />
    </div> : null}
  </div>;
}
