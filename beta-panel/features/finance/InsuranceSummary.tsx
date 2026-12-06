"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { Button } from "@/components/ui/Button";
import { formatCount } from "@/lib/format/numbers";
import { useApiQuery } from "@/lib/use-api-query";

type Row = {coverage_status:string;insurer_id:string|null;insurer_name:string|null;patient_count:number};

export function InsuranceSummary() {
  const [open,setOpen] = useState(false);
  const query = useApiQuery<{items:Row[]}>(open ? "/api/v1/ops/insurance/summary" : null,"بارگذاری گزارش اطلاعات بیمه ناموفق بود");
  return <section className="ds-card space-y-3 p-4" data-testid="insurance-information-report">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="ds-section-title">اطلاعات بیمهٔ بیماران فعال</h2>
      <Button size="sm" variant="subtle" aria-expanded={open} onClick={()=>setOpen(!open)}>{open ? "بستن گزارش" : "نمایش گزارش"}</Button>
    </div>
    {open ? <>
      {query.error ? <Alert>{query.error.message}</Alert> : null}
      {query.loading ? <p role="status" className="ds-hint">در حال دریافت آمار بیمه…</p> : null}
      {query.data?.items.length === 0 ? <p className="ds-hint">بیمار فعالی ثبت نشده است.</p> : null}
      <dl className="divide-y divide-[var(--ds-border)]">
        {query.data?.items.map(row=><div key={`${row.coverage_status}:${row.insurer_id}`} className="flex items-center justify-between gap-2 py-2 text-sm">
          <dt>{row.insurer_name ?? (row.coverage_status==="UNINSURED" ? "فاقد بیمه" : "بیمه نامشخص")}</dt>
          <dd className="tabular-nums">{formatCount(row.patient_count)} بیمار</dd>
        </div>)}
      </dl>
    </> : null}
  </section>;
}
