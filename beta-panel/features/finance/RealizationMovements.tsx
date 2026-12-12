"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { Button } from "@/components/ui/Button";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { buildQuery } from "@/lib/api";
import { formatJalaliDateTime } from "@/lib/format/jalali";
import { useApiQuery } from "@/lib/use-api-query";
import { shareInputValue,type ShareKind } from "@/features/staff/practitioner-share-values";
import { download,printReport } from "./FinancePerformance";
import { useFullReportExport } from "./use-full-report-export";

type Movement = {
  id:string; staff_name:string; service_name:string; department_name:string|null;
  package_use_id:string|null; source_kind:string; source_id:string; occurred_at_utc:string; performed_at_utc:string;
  rule_version:number; rule_valid_from_utc:string; rule_kind:ShareKind; rule_value:string; discount_policy:string;
  tariff_irr:string; discount_irr:string; payable_irr:string; collected_irr:string;
  contractual_irr:string; realized_irr:string; delta_irr:string; clinic_funded_irr:string; clinic_remainder_irr:string|null;
  patient_funded_irr:string; reverses_event_id:string|null;
  default_discount_policy:string; policy_override_id:string|null;
  basis_weight:string|null; gross_basis_irr:string|null; payable_basis_irr:string|null;
};
const kinds:Record<string,string> = {
  APPLY:"تخصیص وصول", REVERSE:"برگشت تخصیص", PERFORMED:"انجام خدمت", POSTED:"ثبت صورتحساب",
  PACKAGE_REBALANCE:"اصلاح تخصیص بین جلسه‌های بسته", PERFORMANCE_REVERSAL:"برگشت سهم بابت اصلاح انجام خدمت", PACKAGE_REDEMPTION:"مصرف جلسه از بسته", CLINIC_ORIGIN:"شناسایی تعهد کلینیک", CLINIC_REVERSAL:"برگشت تعهد کلینیک",
};
const number = new Intl.NumberFormat("en-US");
const amount = (value:string) => number.format(BigInt(value));
const policyName = (value:string) => value==="CLINIC_FUNDED" ? "تخفیف بر عهده کلینیک" : "اثر تخفیف بر سهم درمانگر";
const LIMIT = 25;
const PATH = "/api/v1/finance/practitioner-shares/realizations";
const headings = ["درمانگر","خدمت","بخش","رویداد","شناسه منبع","زمان انجام","زمان رویداد","نسخه قاعده","اعتبار از",
  "تعرفه","تخفیف","قابل پرداخت","وصول خالص","سهم قراردادی","سهم تحقق‌یافته","تغییر سهم","تأمین کلینیک",
  "تأمین از وصول بیمار","مانده کلینیک","شناسهٔ تعهد اصلی","سیاست پیش‌فرض","سیاست اعمال‌شده",
  "وزن مبنا","مبنای تعرفه مشترک","مبنای قابل پرداخت مشترک","شناسهٔ مصرف بسته"];
const movementOutput = (row:Movement) => [
  row.staff_name,row.service_name,row.department_name??"",kinds[row.source_kind]??"",row.source_id,
  formatJalaliDateTime(row.performed_at_utc),formatJalaliDateTime(row.occurred_at_utc),String(row.rule_version),
  formatJalaliDateTime(row.rule_valid_from_utc),row.tariff_irr,row.discount_irr,row.payable_irr,row.collected_irr,
  row.contractual_irr,row.realized_irr,row.delta_irr,row.clinic_funded_irr,row.patient_funded_irr,row.clinic_remainder_irr??"",
  row.reverses_event_id??"",policyName(row.default_discount_policy),policyName(row.discount_policy),
  row.basis_weight??"",row.gross_basis_irr??"",row.payable_basis_irr??"",row.package_use_id??"",
];

export function RealizationMovements({filters,period}: { filters:Record<string,string|boolean|undefined>; period:string }) {
  const [open,setOpen] = useState(false);
  const [offset,setOffset] = useState(0);
  const [printError,setPrintError] = useState(false);
  const [basis,setBasis] = useState("recognition");
  const report = useApiQuery<{items:Movement[];has_more:boolean}>(open
    ? PATH+buildQuery({...filters,date_basis:basis,limit:LIMIT,offset}) : null,
    "بارگذاری رویدادهای سهم ناموفق بود");
  const items = !report.error && !report.loading && !report.refreshing ? report.data?.items ?? [] : [];

  function exportPage(print: boolean) {
    const rows = items.map(movementOutput);
    if (print) setPrintError(!printReport([{title:"رویدادهای این صفحه",headings,rows}],period,"ریز محاسبه و ثبت سهم"));
    else download([headings,...rows],"practitioner-share-events-irr.csv");
  }

  const fullExport = useFullReportExport<{items:Movement[]}>(
    PATH+buildQuery({...filters,date_basis:basis,export_all:true}),
    {headings,output:data=>data.items.map(movementOutput),filename:"practitioner-share-events-range-irr.csv",
      section:"تمام رویدادهای بازه",title:"ریز محاسبه و ثبت سهم",period},
  );

  return <section className="ds-card space-y-3 p-4" data-testid="share-realization-events">
    <Button size="sm" variant="subtle" aria-expanded={open} data-testid="share-realizations-toggle"
      onClick={()=>setOpen(!open)}>ریز محاسبه و رویدادهای سهم</Button>
    {open ? <>
      <SelectMenu label="مبنای بازهٔ رویدادها" value={basis} options={[
        {value:"recognition",label:"تاریخ شناسایی مالی"},
        {value:"performance",label:"تاریخ انجام خدمت"},
      ]} onChange={next=>{setBasis(next);setOffset(0);}} />
      <p className="ds-hint">مبلغ‌ها به ریال‌اند. تعهد کلینیک به معنی پرداخت سهم به درمانگر نیست.</p>
      {report.loading||report.refreshing ? <p role="status" className="ds-hint">در حال دریافت رویدادها…</p> : null}
      {report.error ? <Alert>{report.error.message}</Alert> : null}
      {report.data && !report.loading && !report.error && !items.length ? <p className="ds-hint">رویدادی برای این بازه ثبت نشده است.</p> : null}
      {items.length ? <ul className="divide-y divide-[var(--ds-border)]">
        {items.map(row=><li key={row.id} className="space-y-2 py-3" data-testid="share-realization-event">
          <div className="flex flex-wrap justify-between gap-2 text-sm">
            <div>
              <p className="font-medium">{kinds[row.source_kind]} · {row.staff_name}</p>
              <p className="ds-hint">{row.service_name} · {row.department_name ?? "بدون بخش"} · {formatJalaliDateTime(row.occurred_at_utc)}</p>
            </div>
            <div className="tabular-nums">
              <p>سهم تحقق‌یافته {amount(row.realized_irr)} ریال</p>
              <p className="ds-hint">تغییر {amount(row.delta_irr)} ریال · وصول خالص {amount(row.collected_irr)} ریال</p>
            </div>
          </div>
          <details className="text-sm">
            <summary className="cursor-pointer text-[var(--ds-primary)]">مبنای محاسبه و منبع</summary>
            <p className="mt-2">تعرفه {amount(row.tariff_irr)} · تخفیف {amount(row.discount_irr)} · قابل پرداخت {amount(row.payable_irr)} · سهم قراردادی {amount(row.contractual_irr)} ریال</p>
            <p>قاعدهٔ نسخه {row.rule_version} · {shareInputValue(row.rule_kind,row.rule_value)} {row.rule_kind==="FIXED_IRR" ? "تومان" : "٪"} · {policyName(row.discount_policy)} · معتبر از {formatJalaliDateTime(row.rule_valid_from_utc)}</p>
            {row.policy_override_id ? <p>پیش‌فرض هنگام ثبت استثنا: {policyName(row.default_discount_policy)}</p> : null}
            {row.basis_weight&&row.gross_basis_irr&&row.payable_basis_irr ? <p>خدمت مشترک · وزن {row.basis_weight} · مبنای تعرفه {amount(row.gross_basis_irr)} · مبنای خالص {amount(row.payable_basis_irr)} ریال</p> : null}
            <p>انجام خدمت {formatJalaliDateTime(row.performed_at_utc)} · شناسهٔ منبع <bdi>{row.source_id}</bdi></p>
            {row.clinic_remainder_irr!==null ? <p>مانده منتسب به کلینیک {amount(row.clinic_remainder_irr)} ریال</p> : null}
            {row.clinic_funded_irr!=="0" ? <p>سهم تأمین‌شده توسط کلینیک {amount(row.clinic_funded_irr)} ریال</p> : null}
            {row.reverses_event_id ? <p>تعهد اصلی <bdi className="break-all">{row.reverses_event_id}</bdi></p> : null}
          </details>
        </li>)}
      </ul> : null}
      {items.length ? <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="subtle" onClick={()=>exportPage(false)}>CSV رویدادهای صفحه</Button>
        <Button size="sm" variant="subtle" disabled={fullExport.busy}
          onClick={()=>void fullExport.run(false)}>CSV رویدادهای کل بازه</Button>
        <Button size="sm" variant="subtle" onClick={()=>exportPage(true)}>چاپ رویدادهای صفحه</Button>
        <Button size="sm" variant="subtle" disabled={fullExport.busy}
          onClick={()=>void fullExport.run(true)}>چاپ رویدادهای کل بازه</Button>
      </div> : null}
      {printError ? <Alert>مرورگر پنجرهٔ چاپ را مسدود کرد.</Alert> : null}
      {fullExport.error ? <Alert>{fullExport.error}</Alert> : null}
      {offset || report.data?.has_more ? <div className="flex gap-2">
        <Button size="sm" variant="ghost" disabled={!offset||report.loading||report.refreshing} onClick={()=>setOffset(offset-LIMIT)}>صفحهٔ قبل</Button>
        <Button size="sm" variant="ghost" disabled={!report.data?.has_more||report.loading||report.refreshing} onClick={()=>setOffset(offset+LIMIT)}>صفحهٔ بعد</Button>
      </div> : null}
    </> : null}
  </section>;
}
