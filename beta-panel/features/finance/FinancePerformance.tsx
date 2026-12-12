"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { buildQuery } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { formatJalaliDate } from "@/lib/format/jalali";
import { paymentMethodFa } from "@/lib/format/operational-status";

type Money = string;
type Report = {
  items: { group_id: string | null; label: string | null; gross_irr: Money; discount_irr: Money;
    insurance_expected_irr: Money; patient_payable_irr: Money; allocated_irr: Money; outstanding_irr: Money }[];
  insurance: {label:string;expected_irr:Money;settled_irr:Money}[];
  referrers: {label:string;initial_irr:Money;net_irr:Money}[];
  cash: { department: string | null; method: string; instrument: string | null; received_irr: Money; refunded_irr: Money }[];
};
const GROUPS = [{value:"department",label:"بخش"}, {value:"service",label:"خدمت"}, {value:"practitioner",label:"درمانگر"}];
const HEADINGS = ["عنوان", "ناخالص", "تخفیف سند", "سهم ثبت‌شده بیمه", "سهم بیمار بعد از تعدیل", "تخصیص خالص", "مانده"];
const CASH_HEADINGS = ["بخش", "روش", "دستگاه", "دریافت", "استرداد"];
const number = new Intl.NumberFormat("en-US");
const amounts = (row: Report["items"][number]) => [row.gross_irr,row.discount_irr,row.insurance_expected_irr,
  row.patient_payable_irr,row.allocated_irr,row.outstanding_irr];
const safeCell = (value: string) => '"' + (/^[\s]*[=+@-]/.test(value) && !/^-?\d+$/.test(value) ? "'" : "") + value.replaceAll('"','""') + '"';

export function download(rows: string[][], name: string) {
  const blob = new Blob(["\uFEFF", rows.map(r => r.map(safeCell).join(",")).join("\r\n")], {type:"text/csv;charset=utf-8"});
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function printReport(sections: {title:string; headings:string[]; rows:string[][]}[], period: string,
                            reportTitle = "گزارش عملکرد مالی", unit = "ریال", view = window.open("", "_blank")) {
  if (!view) return false;
  view.opener = null;
  const doc = view.document;
  doc.documentElement.lang = "fa";
  doc.documentElement.dir = "rtl";
  doc.title = reportTitle;
  const style = doc.createElement("style");
  style.textContent = "body{font:14px sans-serif;margin:20px}table{width:100%;border-collapse:collapse}th,td{padding:7px;border:1px solid #ccd3de;text-align:start;overflow-wrap:anywhere}thead{display:table-header-group}tr{break-inside:avoid}h2{break-after:avoid}";
  doc.head.append(style);
  const title = doc.createElement("h1");
  title.textContent = unit ? `${reportTitle} · ${unit}` : reportTitle;
  const range = doc.createElement("p");
  range.textContent = period;
  doc.body.replaceChildren(title,range);
  for (const section of sections) {
    const heading = doc.createElement("h2");
    heading.textContent = section.title;
    const table = doc.createElement("table");
    const header = table.createTHead().insertRow();
    for (const label of section.headings) {
      const cell = doc.createElement("th");
      cell.textContent = label;
      header.append(cell);
    }
    const body = table.createTBody();
    for (const row of section.rows) {
      const line = body.insertRow();
      for (const value of row) {
        const cell = line.insertCell();
        if (/^-?\d+(?:,\d{3})*$/.test(value)) {
          cell.dir = "ltr";
          cell.style.textAlign = "right";
        }
        cell.textContent = value;
      }
    }
    doc.body.append(heading,table);
  }
  view.focus();
  view.print();
  return true;
}

type Period = {start:string;end:string};

export function FinancePerformance({range, comparisonRange=null, refresh=0, compact=false}: {
  range: Period | null; comparisonRange?: Period | null; refresh?:number; compact?:boolean;
}) {
  const [printError,setPrintError] = useState(false);
  const [dimension, setDimension] = useState("department");
  const report = useApiQuery<Report>(range ? "/api/v1/finance/performance"+buildQuery({
    start_at_utc: range.start,end_at_utc:range.end,dimension,
  }) : null,"بارگذاری گزارش عملکرد ناموفق بود",refresh);
  const comparison = useApiQuery<Report>(comparisonRange ? "/api/v1/finance/performance"+buildQuery({
    start_at_utc: comparisonRange.start,end_at_utc:comparisonRange.end,dimension,
  }) : null,"بارگذاری بازهٔ قبل ناموفق بود",refresh);
  const data = report.data;
  if (!range) return null;
  const billed = data?.items.map(r => [r.label || "بدون انتساب", ...amounts(r)]) ?? [];
  const cash = data?.cash.map(r => [r.department || "بدون بخش",paymentMethodFa(r.method),r.instrument || "—",r.received_irr,r.refunded_irr]) ?? [];
  const max = data?.items.reduce((m,r) => Math.max(m,Number(r.gross_irr)),1) ?? 1;
  return <section className="ds-card p-4 space-y-3" data-testid="finance-performance" aria-labelledby="finance-performance-title">
    <div className="flex flex-wrap gap-3 justify-between items-end">
      <div>
        <h2 className="ds-section-title" id="finance-performance-title">عملکرد مالی</h2>
        <p className="ds-hint">مبالغ به ریال. ماندهٔ اسناد ثبت‌شده در بازه، تا پایان همان بازه محاسبه می‌شود.</p>
      </div>
      <SelectMenu label="گروه‌بندی" options={GROUPS} value={dimension} onChange={setDimension} testId="finance-performance-group" />
    </div>
    {report.error ? <Alert>{report.error.message}</Alert> : null}
    {report.loading || report.refreshing ? <p role="status" className="ds-hint">در حال دریافت عملکرد…</p> : null}
    {data && !report.error && !report.loading && !report.refreshing ? <>
      {compact ? <div className="grid gap-3">
        {comparison.error ? <Alert>{comparison.error.message}</Alert> : null}
        {comparison.loading || comparison.refreshing ? <p role="status" className="ds-hint">در حال دریافت بازهٔ قبل…</p> : null}
        {comparison.data && !comparison.error && !comparison.loading && !comparison.refreshing ?
          <dl className="grid grid-cols-2 gap-3 border-b border-[var(--ds-border)] pb-3 text-sm" data-testid="dashboard-finance-comparison">
            <div><dt>ناخالص بازهٔ انتخابی</dt><dd className="mt-1 font-bold tabular-nums">{number.format(reportGross(data))}</dd></div>
            <div><dt>ناخالص بازهٔ هم‌طول قبلی</dt><dd className="mt-1 font-bold tabular-nums">{number.format(reportGross(comparison.data))}</dd></div>
          </dl> : null}
        {data.items.slice(0,5).map((r,i) => <div key={i}>
          <div className="flex justify-between gap-2 text-sm"><span>{r.label || "بدون انتساب"}</span><b>{number.format(BigInt(r.gross_irr))}</b></div>
          <progress className="w-full accent-[var(--ds-accent)]" aria-label={r.label || "بدون انتساب"} max={max} value={Number(r.gross_irr)} />
        </div>)}
        {!data.items.length ? <p className="ds-hint">سندی در بازه ثبت نشده است.</p> : null}
      </div> : <>
        <ReportTable headings={HEADINGS} rows={billed} numericFrom={1}/>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="subtle" disabled={!billed.length && !cash.length} onClick={()=>{
            const period = formatJalaliDate(range.start) + " تا " + formatJalaliDate(new Date(Date.parse(range.end)-1).toISOString());
            setPrintError(!printReport([
              {title:"عملکرد به تفکیک " + GROUPS.find(g=>g.value===dimension)?.label,headings:HEADINGS,rows:billed},
              {title:"گردش پرداخت",headings:CASH_HEADINGS,rows:cash},
              {title:"بیمه",headings:["بیمه","تعهد","تسویه"],rows:data.insurance.map(r=>[r.label,r.expected_irr,r.settled_irr])},
              {title:"ارجاع‌دهندگان",headings:["ارجاع‌دهنده","سهم ثبت‌شده","پس از تعدیل"],rows:data.referrers.map(r=>[r.label,r.initial_irr,r.net_irr])},
            ],period));
          }}>چاپ گزارش</Button>
          <Button size="sm" variant="subtle" disabled={!billed.length} onClick={() => download([HEADINGS,...billed],"clinic-performance-irr.csv")}>خروجی عملکرد CSV</Button>
          <Button size="sm" variant="subtle" disabled={!cash.length} onClick={() => download([CASH_HEADINGS,...cash],"clinic-cash-irr.csv")}>خروجی گردش CSV</Button>
        </div>
        {printError ? <Alert>مرورگر پنجرهٔ چاپ را مسدود کرد.</Alert> : null}
        <h3 className="font-medium">گردش نقدی و پرداخت بر اساس زمان تراکنش</h3>
        <ReportTable headings={CASH_HEADINGS} rows={cash} numericFrom={3}/>
        <h3 className="font-medium">بیمه · تعهد و تسویه ثبت‌شده</h3>
        <ReportTable headings={["بیمه","تعهد","تسویه خالص"]} numericFrom={1}
          rows={data.insurance.map(r=>[r.label,r.expected_irr,r.settled_irr])}/>
        <h3 className="font-medium">سهم ثبت‌شدهٔ ارجاع‌دهندگان</h3>
        <ReportTable headings={["ارجاع‌دهنده","سهم ثبت‌شده","پس از تعدیل"]} numericFrom={1}
          rows={data.referrers.map(r=>[r.label,r.initial_irr,r.net_irr])}/>
      </>}
    </> : null}
  </section>;
}

function reportGross(report: Report): bigint {
  return report.items.reduce((total,row) => total + BigInt(row.gross_irr),BigInt(0));
}

function ReportTable({headings, rows, numericFrom}: {headings:string[];rows:string[][];numericFrom:number}) {
  if (!rows.length) return <p className="ds-hint">داده‌ای در بازهٔ انتخابی ثبت نشده است.</p>;
  return <div className="overflow-x-auto"><table className="w-full text-sm text-start">
    <thead><tr>{headings.map(h => <th className="p-2 text-start font-semibold" key={h}>{h}</th>)}</tr></thead>
    <tbody>{rows.map((r,i) => <tr key={i} className="border-t border-[var(--ds-border)]">
      {r.map((v,j) => <td className="p-2 tabular-nums" key={j}>{j >= numericFrom ? number.format(BigInt(v)) : v}</td>)}
    </tr>)}</tbody>
  </table></div>;
}
