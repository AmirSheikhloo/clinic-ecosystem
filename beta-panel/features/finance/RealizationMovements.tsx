"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { Button } from "@/components/ui/Button";
import { apiJson,buildQuery } from "@/lib/api";
import { formatJalaliDateTime } from "@/lib/format/jalali";
import { useApiQuery } from "@/lib/use-api-query";
import { shareInputValue,type ShareKind } from "@/features/staff/practitioner-share-values";
import { download,printReport } from "./FinancePerformance";

type Movement = {
  id:string; staff_name:string; service_name:string; department_name:string|null;
  source_kind:string; source_id:string; occurred_at_utc:string; performed_at_utc:string;
  rule_version:number; rule_valid_from_utc:string; rule_kind:ShareKind; rule_value:string; discount_policy:string;
  tariff_irr:string; discount_irr:string; payable_irr:string; collected_irr:string;
  contractual_irr:string; realized_irr:string; delta_irr:string; clinic_funded_irr:string; clinic_remainder_irr:string|null;
};
const kinds:Record<string,string> = {
  APPLY:"تخصیص وصول", REVERSE:"برگشت تخصیص", PERFORMED:"انجام خدمت", POSTED:"ثبت صورتحساب",
};
const number = new Intl.NumberFormat("en-US");
const amount = (value:string) => number.format(BigInt(value));
const LIMIT = 25;
const PATH = "/api/v1/finance/practitioner-shares/realizations";
const headings = ["درمانگر","خدمت","بخش","رویداد","شناسه منبع","زمان انجام","زمان رویداد","نسخه قاعده","اعتبار از",
  "تعرفه","تخفیف","قابل پرداخت","وصول خالص","سهم قراردادی","سهم تحقق‌یافته","تغییر سهم","تأمین کلینیک","مانده کلینیک"];
const movementOutput = (row:Movement) => [
  row.staff_name,row.service_name,row.department_name??"",kinds[row.source_kind]??"",row.source_id,
  formatJalaliDateTime(row.performed_at_utc),formatJalaliDateTime(row.occurred_at_utc),String(row.rule_version),
  formatJalaliDateTime(row.rule_valid_from_utc),row.tariff_irr,row.discount_irr,row.payable_irr,row.collected_irr,
  row.contractual_irr,row.realized_irr,row.delta_irr,row.clinic_funded_irr,row.clinic_remainder_irr??"",
];

export function RealizationMovements({filters,period}: { filters:Record<string,string|boolean|undefined>; period:string }) {
  const [open,setOpen] = useState(false);
  const [offset,setOffset] = useState(0);
  const [printError,setPrintError] = useState(false);
  const [exporting,setExporting] = useState(false);
  const [exportError,setExportError] = useState("");
  const report = useApiQuery<{items:Movement[];has_more:boolean}>(open
    ? PATH+buildQuery({...filters,limit:LIMIT,offset}) : null,
    "بارگذاری رویدادهای سهم ناموفق بود");
  const items = !report.error && !report.loading && !report.refreshing ? report.data?.items ?? [] : [];

  function exportPage(print: boolean) {
    const rows = items.map(movementOutput);
    if (print) setPrintError(!printReport([{title:"رویدادهای این صفحه",headings,rows}],period,"ریز محاسبه و ثبت سهم"));
    else download([headings,...rows],"practitioner-share-events-irr.csv");
  }

  async function exportRange() {
    if (exporting) return;
    setExporting(true);
    setExportError("");
    try {
      const result = await apiJson<{items:Movement[]}>(PATH+buildQuery({...filters,export_all:true}),
        {fallbackMessage:"دریافت خروجی کامل رویدادها ناموفق بود"});
      if (!result.ok) {setExportError(result.message);return;}
      download([headings,...result.data.items.map(movementOutput)],"practitioner-share-events-range-irr.csv");
    } finally {setExporting(false);}
  }

  return <section className="ds-card space-y-3 p-4" data-testid="share-realization-events">
    <Button size="sm" variant="subtle" aria-expanded={open} data-testid="share-realizations-toggle"
      onClick={()=>setOpen(!open)}>ریز محاسبه و رویدادهای سهم</Button>
    {open ? <>
      <p className="ds-hint">بازه بر زمان ثبت رویداد اعمال می‌شود. مبلغ‌ها به ریال‌اند. برگشت تخصیص، کاهش مبلغ منتسب به خدمت را نشان می‌دهد.</p>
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
            <p>قاعدهٔ نسخه {row.rule_version} · {shareInputValue(row.rule_kind,row.rule_value)} {row.rule_kind==="FIXED_IRR" ? "تومان" : "٪"} · {
              row.discount_policy==="CLINIC_FUNDED" ? "تخفیف از سهم کلینیک" : "اثر تخفیف بر سهم"
            } · معتبر از {formatJalaliDateTime(row.rule_valid_from_utc)}</p>
            <p>انجام خدمت {formatJalaliDateTime(row.performed_at_utc)} · شناسهٔ منبع <bdi>{row.source_id}</bdi></p>
            {row.clinic_remainder_irr!==null ? <p>مانده منتسب به کلینیک {amount(row.clinic_remainder_irr)} ریال</p> : null}
            {row.clinic_funded_irr!=="0" ? <p>کسری تأمین کلینیک {amount(row.clinic_funded_irr)} ریال</p> : null}
          </details>
        </li>)}
      </ul> : null}
      {items.length ? <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="subtle" onClick={()=>exportPage(false)}>CSV رویدادهای صفحه</Button>
        <Button size="sm" variant="subtle" loading={exporting} disabled={exporting}
          onClick={()=>void exportRange()}>CSV رویدادهای کل بازه</Button>
        <Button size="sm" variant="subtle" onClick={()=>exportPage(true)}>چاپ رویدادهای صفحه</Button>
      </div> : null}
      {printError ? <Alert>مرورگر پنجرهٔ چاپ را مسدود کرد.</Alert> : null}
      {exportError ? <Alert>{exportError}</Alert> : null}
      {offset || report.data?.has_more ? <div className="flex gap-2">
        <Button size="sm" variant="ghost" disabled={!offset||report.loading||report.refreshing} onClick={()=>setOffset(offset-LIMIT)}>صفحهٔ قبل</Button>
        <Button size="sm" variant="ghost" disabled={!report.data?.has_more||report.loading||report.refreshing} onClick={()=>setOffset(offset+LIMIT)}>صفحهٔ بعد</Button>
      </div> : null}
    </> : null}
  </section>;
}
