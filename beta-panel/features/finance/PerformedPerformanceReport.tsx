"use client";

import Link from "next/link";
import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { useSession } from "@/components/session/SessionProvider";
import { Button } from "@/components/ui/Button";
import { buildQuery } from "@/lib/api";
import { formatJalaliDateTime } from "@/lib/format/jalali";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { useFullReportExport } from "./use-full-report-export";

const moneyColumns = [
  ["gross_irr","ناخالص"],["discount_irr","تخفیف"],["other_reduction_irr","یارانه و گردکردن کاهشی"],
  ["surcharge_irr","گردکردن افزایشی"],["insurance_irr","سهم موردانتظار بیمه"],["payable_irr","تعهد بیمار"],
  ["applied_irr","وصول تخصیص‌یافته"],["package_unit_allocated_irr","پوشش خالص از بسته"],["reversed_irr","برگشت تخصیص"],["refunded_irr","استرداد"],
  ["contractual_irr","سهم قراردادی"],["earned_irr","تحقق مثبت"],["adjusted_irr","تعدیل کاهشی"],
  ["net_irr","سهم خالص"],["historical_net_irr","سهم دفتر قدیمی"],["funded_irr","کسری تأمین کلینیک"],
  ["remainder_irr","مانده منتسب به کلینیک"],
] as const;
type Source = {line_id:string;invoice_id:string;invoice_number:string;unit_tariff_irr:string;package_id?:string};
type Row = {id:string;occurred_at_utc:string;service_name:string;department_name:string|null;
  practitioners:string[];sources:Source[]} & Record<typeof moneyColumns[number][0],string|null>;
type Report = {items:Row[];performed_count:number;has_more:boolean};
const PATH = "/api/v1/finance/performed-performance";
const LIMIT = 25;
const headings = ["خدمت","بخش","درمانگران مرتبط","زمان انجام","صورتحساب","تعرفه ردیف",
  ...moneyColumns.map(([,label])=>label)];
const amount = (irr:string|null) => irr===null ? "—" : BigInt(irr).toLocaleString("en-US");
const rowOutput = (row:Row) => [row.service_name,row.department_name??"عمومی",
  row.practitioners.join("، "),formatJalaliDateTime(row.occurred_at_utc),
  row.sources.map(source=>source.invoice_number).join("، "),row.sources.map(source=>source.unit_tariff_irr).join("، "),
  ...moneyColumns.map(([key])=>row[key]??""),
];

export function PerformedPerformanceReport({range,refresh}: {range:{start:string;end:string}|null;refresh:number}) {
  const {can} = useSession();
  const [open,setOpen] = useState(false);
  const [service,setService] = useState("");
  const [department,setDepartment] = useState("");
  const [staff,setStaff] = useState("");
  const [offset,setOffset] = useState(0);
  const rangeKey = range ? range.start+range.end : "";
  const [lastRange,setLastRange] = useState(rangeKey);
  if (lastRange!==rangeKey) {
    setLastRange(rangeKey);
    setOffset(0);
  }
  const filter = {start_at_utc:range?.start,end_at_utc:range?.end,staff_id:staff,service_id:service,department_id:department};
  const query = useApiQuery<Report>(open && range ? PATH+buildQuery({...filter,offset,limit:LIMIT}) : null,
    "بارگذاری عملکرد خدمات ناموفق بود",refresh);
  const catalog = useApiQuery<{items:{id:string;service_name:string}[]} | {id:string;service_name:string}[]>(
    open && can(P.catalogServicesRead) ? "/api/v1/catalog/services" : null);
  const departments = useApiQuery<{items:{id:string;department_name:string}[]}>(
    open && (can(P.departmentsView)||can(P.departmentsManage)) ? "/api/v1/ops/departments" : null);
  const practitioners = useApiQuery<{items:{staff_profile_id:string;first_name:string;last_name:string;staff_kind:string}[]}>(
    open && can(P.staffView) ? "/api/v1/staff?limit=100" : null);
  const fullExport = useFullReportExport<Report>(PATH+buildQuery({...filter,export_all:true}),{
    headings,output:data=>data.items.map(rowOutput),filename:"performed-services-irr.csv",
    section:"همهٔ خدمات انجام‌شدهٔ یافت‌شده",title:"عملکرد خدمات انجام‌شده",
    period:range ? `از ${formatJalaliDateTime(range.start)} تا پیش از ${formatJalaliDateTime(range.end)}` : "",
  });
  const items = !query.refreshing && !query.error ? query.data?.items ?? [] : [];
  const services = Array.isArray(catalog.data) ? catalog.data : catalog.data?.items ?? [];
  const staffOptions = (practitioners.data?.items ?? [])
    .filter(row=>["DOCTOR","SPECIALIST","PRACTITIONER","MULTI_PRACTITIONER"].includes(row.staff_kind));

  return <section className="ds-card space-y-3 p-4" data-testid="performed-performance">
    <Button size="sm" variant="subtle" aria-expanded={open} onClick={()=>setOpen(!open)}>عملکرد خدمات انجام‌شده</Button>
    {open ? <>
      <p className="ds-hint">بازه بر زمان انجام خدمت اعمال می‌شود. هر خدمت یک بار نمایش داده می‌شود. مبالغ از اسناد و رویدادهای ثبت‌شده تا پایان بازه می‌آیند.</p>
      <div className="grid gap-3 sm:grid-cols-3">
        {services.length ? <SelectMenu label="خدمت" searchable value={service}
          options={[{value:"",label:"همهٔ خدمات"},...services.map(row=>({value:row.id,label:row.service_name}))]}
          onChange={value=>{setService(value);setOffset(0);}} /> : null}
        {departments.data?.items.length ? <SelectMenu label="بخش" searchable value={department}
          options={[{value:"",label:"همهٔ بخش‌ها"},...departments.data.items.map(row=>({value:row.id,label:row.department_name}))]}
          onChange={value=>{setDepartment(value);setOffset(0);}} /> : null}
        {staffOptions.length ? <SelectMenu label="درمانگر" searchable value={staff}
          options={[{value:"",label:"همهٔ درمانگران"},...staffOptions.map(row=>({
            value:row.staff_profile_id,label:`${row.first_name} ${row.last_name}`,
          }))]} onChange={value=>{setStaff(value);setOffset(0);}} /> : null}
      </div>
      {query.loading || query.refreshing ? <p role="status" className="ds-hint">در حال دریافت عملکرد…</p> : null}
      {query.error || fullExport.error ? <Alert>{query.error?.message ?? fullExport.error}</Alert> : null}
      {query.data && !query.refreshing && !query.error ? <p className="text-sm">{query.data.performed_count} خدمت انجام‌شده</p> : null}
      {query.data && !query.refreshing && !items.length ? <p className="ds-hint">خدمتی در این بازه پیدا نشد.</p> : null}
      {items.length ? <>
        <p className="ds-hint">مبالغ به ریال‌اند. سهم ثبت‌شده به دفتر می‌خورد و وضعیت پرداخت به درمانگر در این گزارش نمایش داده نمی‌شود.</p>
        <ul className="divide-y divide-[var(--ds-border)]">
          {items.map(row=><li className="space-y-2 py-3" key={row.id} data-testid="performed-performance-row">
            <div className="flex flex-wrap justify-between gap-2">
              <div><p className="font-medium">{row.service_name} · {row.department_name??"عمومی"}</p>
                <p className="ds-hint">{row.practitioners.join("، ") || "درمانگر مرتبط ثبت نشده"} · {formatJalaliDateTime(row.occurred_at_utc)}</p></div>
              <div className="text-sm"><p>{row.package_unit_allocated_irr!=null?"پوشش خالص از بسته":"وصول منتسب"}{" "}
                <bdi>{amount(row.package_unit_allocated_irr??row.applied_irr)}</bdi></p>
                <p>سهم خالص <bdi>{amount(row.net_irr)}</bdi></p></div>
            </div>
            <details className="text-sm">
              <summary className="cursor-pointer">ریز مبالغ و اسناد</summary>
              <dl className="grid gap-2 py-3 sm:grid-cols-3">
                {moneyColumns.map(([key,label])=><div key={key}><dt className="ds-hint">{label}</dt><dd><bdi>{amount(row[key])}</bdi></dd></div>)}
              </dl>
              {can(P.financeInvoiceView) ? row.sources.map(source=><Link className="ds-btn ds-btn-ghost ds-btn-sm"
                key={source.line_id} href={`/finance?invoice=${source.invoice_id}`}>
                {source.package_id?"صورتحساب بسته":"سند"} {source.invoice_number} · {source.package_id?"ارزش جلسه":"تعرفه"} <bdi>{amount(source.unit_tariff_irr)}</bdi>
              </Link>) : null}
            </details>
          </li>)}
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="subtle" disabled={fullExport.busy}
            onClick={()=>void fullExport.run(false)}>CSV عملکرد کل بازه</Button>
          <Button size="sm" variant="subtle" disabled={fullExport.busy}
            onClick={()=>void fullExport.run(true)}>چاپ عملکرد کل بازه</Button>
        </div>
      </> : null}
      {offset>0 || query.data?.has_more ? <nav className="flex gap-2" aria-label="صفحه‌بندی خدمات انجام‌شده">
        <Button size="sm" variant="ghost" disabled={offset===0} onClick={()=>setOffset(offset-LIMIT)}>صفحهٔ قبل</Button>
        <Button size="sm" variant="ghost" disabled={!query.data?.has_more} onClick={()=>setOffset(offset+LIMIT)}>صفحهٔ بعد</Button>
      </nav> : null}
    </> : null}
  </section>;
}
