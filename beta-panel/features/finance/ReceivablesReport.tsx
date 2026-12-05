"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { buildQuery } from "@/lib/api";
import { formatJalaliDateTime, formatJalaliFromTehranYmd } from "@/lib/format/jalali";
import { formatToman } from "@/lib/format/money";
import { useApiQuery } from "@/lib/use-api-query";
import { ReceivableDueDateDialog } from "./ReceivableDueDateDialog";
import { useFullReportExport } from "./use-full-report-export";

type Receivable = {id:string;invoice_number:string;posted_at_utc:string;department_name:string|null;
  age_days:number;outstanding_irr:string;due_date:string|null;is_overdue:boolean|null};
type Report = {items:Receivable[];has_more:boolean;total:number;outstanding_irr:string;aged_30_irr:string};
const PATH = "/api/v1/finance/receivables";
const LIMIT = 25;
const ages = [{value:"0",label:"همهٔ بدهی‌ها"},{value:"30",label:"30 روز و بیشتر"},
  {value:"60",label:"60 روز و بیشتر"},{value:"90",label:"90 روز و بیشتر"}];
const headings = ["صورتحساب","تاریخ ثبت","بخش ثبت سند","عمر بدهی (روز)","مانده (ریال)","سررسید توافقی","وضعیت سررسید"];
const rowOutput = (row:Receivable) => [
  row.invoice_number,formatJalaliDateTime(row.posted_at_utc),row.department_name??"عمومی یا چندبخشی",
  String(row.age_days),row.outstanding_irr, row.due_date ? formatJalaliFromTehranYmd(row.due_date) : "—",
  row.is_overdue === null ? "—" : row.is_overdue ? "گذشته از سررسید" : "در مهلت پرداخت",
];


export function ReceivablesReport({cutoff,refresh,initialOpen,canReadTerms,canEditTerms}: {
  cutoff?:string;refresh:number;initialOpen:boolean;canReadTerms:boolean;canEditTerms:boolean;
}) {
  const [selected, setSelected] = useState<Receivable | null>(null);
  const [open,setOpen] = useState(initialOpen);
  const [age,setAge] = useState("0");
  const [offset,setOffset] = useState(0);
  const [lastCutoff,setLastCutoff] = useState(cutoff);
  if (lastCutoff!==cutoff) {
    setLastCutoff(cutoff);
    setOffset(0);
  }
  const filter = {end_at_utc:cutoff,min_age_days:age};
  const query = useApiQuery<Report>(open && cutoff ? PATH+buildQuery({...filter,offset,limit:LIMIT}) : null,
    "بارگذاری گزارش مطالبات ناموفق بود",refresh);
  const report = !query.refreshing && !query.error ? query.data : null;
  const fullExport = useFullReportExport<Report>(PATH+buildQuery({...filter,export_all:true}),{
    headings,output:data=>data.items.map(rowOutput),filename:"receivables-irr.csv",
    section:"مانده‌ها به تاریخ ثبت",title:"عمر مطالبات بیماران",period:cutoff ? formatJalaliDateTime(cutoff) : "",
  });

  return <section className="ds-card space-y-3 p-4" data-testid="finance-receivables">
    <Button size="sm" variant="subtle" aria-expanded={open} onClick={()=>setOpen(!open)}>گزارش عمر مطالبات</Button>
    {open ? <>
      <p className="ds-hint">عمر بدهی از تاریخ ثبت نهایی صورتحساب تا پایان روز انتخابی محاسبه می‌شود. وضعیت سررسید بر اساس تاریخ توافقی ثبت‌شده تا پایان همان روز است.</p>
      <div className="max-w-xs">
        <SelectMenu label="عمر بدهی" value={age} options={ages}
          onChange={value=>{setAge(value);setOffset(0);}} />
      </div>
      {query.loading || query.refreshing ? <p role="status" className="ds-hint">در حال دریافت مطالبات…</p> : null}
      {query.error || fullExport.error ? <Alert>{query.error?.message ?? fullExport.error}</Alert> : null}
      {!cutoff ? <p className="ds-hint">بازهٔ مالی معتبر را انتخاب کنید.</p> : null}
      {report ? <>
        <p className="text-sm">ماندهٔ {report.total} صورتحساب <bdi dir="ltr">{formatToman(report.outstanding_irr)}</bdi> تومان
          {age==="0" ? <> · بدهی 30 روز به بالا <bdi dir="ltr">{formatToman(report.aged_30_irr)}</bdi> تومان</> : null}
        </p>
        {report.items.length ? <>
          <div className="overflow-x-auto"><table className="w-full text-start text-sm">
            <thead><tr>{headings.map((label, index)=><th className="p-2 text-start" key={label}>{index === 4 ? "مانده (تومان)" : label}</th>)}
              {canReadTerms ? <th className="p-2 text-start">سوابق سررسید</th> : null}
            </tr></thead>
            <tbody>{report.items.map(row=><tr className="border-t border-[var(--ds-border)]" key={row.id}>
              {rowOutput(row).map((value,index)=><td key={index} className="p-2">
                {index===4 ? <bdi dir="ltr">{formatToman(value)}</bdi> : value}
              </td>)}
              {canReadTerms ? <td className="p-2"><Button variant="ghost" size="sm"
                onClick={() => setSelected(row)}>سررسید</Button></td> : null}
            </tr>)}</tbody>
          </table></div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="subtle" disabled={fullExport.busy}
              onClick={()=>void fullExport.run(false)}>CSV مطالبات</Button>
            <Button size="sm" variant="subtle" disabled={fullExport.busy}
              onClick={()=>void fullExport.run(true)}>چاپ مطالبات</Button>
          </div>
        </> : <p className="ds-hint">صورتحساب دارای مانده در این دسته پیدا نشد.</p>}
      </> : null}
      {offset>0 || report?.has_more ? <nav className="flex gap-2" aria-label="صفحه‌بندی مطالبات">
        <Button size="sm" variant="ghost" disabled={offset===0} onClick={()=>setOffset(offset-LIMIT)}>صفحهٔ قبل</Button>
        <Button size="sm" variant="ghost" disabled={!report?.has_more} onClick={()=>setOffset(offset+LIMIT)}>صفحهٔ بعد</Button>
      </nav> : null}
    </> : null}
    {selected ? <ReceivableDueDateDialog invoice={selected} canEdit={canEditTerms}
      onClose={() => setSelected(null)} onSaved={query.reload} /> : null}
  </section>;
}
