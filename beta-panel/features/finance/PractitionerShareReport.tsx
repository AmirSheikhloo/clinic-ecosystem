"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { AccessDenied } from "@/components/feedback/AccessDenied";
import { Alert } from "@/components/feedback/Alert";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { JalaliDateField } from "@/components/forms/jalali/JalaliDateField";
import { useSession } from "@/components/session/SessionProvider";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { apiJson,buildQuery } from "@/lib/api";
import { parseUuidQueryParam } from "@/lib/deep-links";
import { formatJalaliFromTehranYmd } from "@/lib/format/jalali";
import { P } from "@/lib/permissions";
import { tehranTodayYmd } from "@/lib/tehran";
import { useApiQuery } from "@/lib/use-api-query";
import { customFinancePeriodBounds, financePeriodBounds } from "./finance-period";
import { download, printReport } from "./FinancePerformance";
import { RealizationMovements } from "./RealizationMovements";

type ShareRow = {staff_profile_id:string;staff_name:string;service_id:string|null;service_name:string|null;
  department_id:string|null;department_name:string|null;gross_share_irr:string;adjustment_irr:string;net_share_irr:string};
type CatalogService = {id:string;service_name:string};
const HEADINGS = ["درمانگر", "خدمت", "بخش", "سهم ثبت‌شده", "تعدیلات", "سهم خالص"];
const PERIODS = [{value:"1",label:"روزانه"},{value:"7",label:"7 روز اخیر"},{value:"30",label:"30 روز اخیر"},{value:"custom",label:"بازهٔ سفارشی"}];
const LIMIT = 25;
const number = new Intl.NumberFormat("en-US");
const outputRow = (row:ShareRow) => [row.staff_name,row.service_name ?? "—",row.department_name ?? "—",
  row.gross_share_irr,row.adjustment_irr,row.net_share_irr];

export function PractitionerShareReport() {
  const {can,status} = useSession();
  const manager = can(P.practitionerShareReport);
  const allowed = manager || can(P.practitionerShareViewOwn);
  const staffParam = parseUuidQueryParam(useSearchParams().get("staff")) ?? "";
  const [staff,setStaff] = useState(staffParam);
  const [service,setService] = useState("");
  const [department,setDepartment] = useState("");
  const [days,setDays] = useState<"1"|"7"|"30"|"custom">("30");
  const today = tehranTodayYmd();
  const [start,setStart] = useState(today);
  const [end,setEnd] = useState(today);
  const [offset,setOffset] = useState(0);
  const [printError,setPrintError] = useState(false);
  const [exporting,setExporting] = useState(false);
  const [exportError,setExportError] = useState("");
  const bounds = days === "custom" ? customFinancePeriodBounds(start,end) : financePeriodBounds(end,Number(days) as 1|7|30);
  const filters = {
    start_at_utc:bounds?.start,end_at_utc:bounds?.end,staff_id:manager ? staff || undefined : undefined,
    service_id:service || undefined,department_id:department || undefined,own:manager ? undefined : "true",
  };
  const services = useApiQuery<{items:CatalogService[]}|CatalogService[]>(allowed && can(P.catalogServicesRead) ? "/api/v1/catalog/services" : null,"بارگذاری خدمات ناموفق بود");
  const departments = useApiQuery<{items:{id:string;department_name:string}[]}>(allowed && (can(P.departmentsView)||can(P.departmentsManage)) ? "/api/v1/ops/departments" : null,"بارگذاری بخش‌ها ناموفق بود");
  const staffQuery = useApiQuery<{items:{staff_profile_id:string;first_name:string;last_name:string;staff_kind:string}[]}>(manager && can(P.staffView) ? "/api/v1/staff?limit=100" : null,"بارگذاری درمانگران ناموفق بود");
  const report = useApiQuery<{items:ShareRow[];has_more:boolean}>(status === "ready" && allowed && bounds
    ? "/api/v1/finance/practitioner-shares/recorded"+buildQuery({...filters,limit:LIMIT,offset}) : null,"بارگذاری گزارش سهم ناموفق بود");
  if (status === "loading") return <PageSkeleton/>;
  if (!allowed) return <AccessDenied what="گزارش سهم درمانگران"/>;

  const staffOptions = (staffQuery.data?.items ?? []).filter(row => ["DOCTOR","SPECIALIST","PRACTITIONER","MULTI_PRACTITIONER"].includes(row.staff_kind))
    .map(row => ({value:row.staff_profile_id,label:`${row.first_name} ${row.last_name}`}));
  if (staff && !staffOptions.some(option=>option.value===staff)) staffOptions.push({value:staff,label:"درمانگر انتخاب‌شده"});
  const rows = report.data?.items ?? [];
  const output = rows.map(outputRow);

  async function exportRange() {
    if (exporting) return;
    setExporting(true);
    setExportError("");
    try {
      const result = await apiJson<{items:ShareRow[]}>("/api/v1/finance/practitioner-shares/recorded"+
        buildQuery({...filters,export_all:true}),{fallbackMessage:"دریافت خروجی کامل سهم ناموفق بود"});
      if (!result.ok) {setExportError(result.message);return;}
      download([HEADINGS,...result.data.items.map(outputRow)],"practitioner-shares-range-irr.csv");
    } finally {setExporting(false);}
  }

  return <main className="space-y-4" data-testid="practitioner-share-report">
    <PageHeader title={manager ? "گزارش سهم درمانگران" : "سهم ثبت‌شدهٔ من"} description="مبالغ به ریال بر اساس تاریخ تحقق و تعدیل سهم. تعدیلات سهم‌های قدیمی تا پایان بازه اعمال می‌شوند." />
    <section className="ds-card grid items-end gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4">
      <SelectMenu label="بازه گزارش" value={days} options={PERIODS} onChange={value=>{setDays(value as typeof days);setOffset(0);}} testId="share-report-period" />
      {manager && (staffOptions.length>0 || staff) ? <SelectMenu label="درمانگر" searchable value={staff}
        options={[{value:"",label:"همهٔ درمانگران"},...staffOptions]} onChange={value=>{setStaff(value);setOffset(0);}} /> : null}
      {services.data ? <SelectMenu label="خدمت" searchable value={service} options={[{value:"",label:"همهٔ خدمات"},
        ...(Array.isArray(services.data) ? services.data : services.data.items).map(row=>({value:row.id,label:row.service_name}))]} onChange={value=>{setService(value);setOffset(0);}}/> : null}
      {departments.data ? <SelectMenu label="بخش" searchable value={department} options={[{value:"",label:"همهٔ بخش‌ها"},
        ...departments.data.items.map(row=>({value:row.id,label:row.department_name}))]} onChange={value=>{setDepartment(value);setOffset(0);}}/> : null}
      {days === "custom" ? <>
        <JalaliDateField label="از تاریخ" value={start} onChange={value=>{setStart(value);setOffset(0);}} max={today} testId="share-period-start"/>
        <JalaliDateField label="تا تاریخ" value={end} onChange={value=>{setEnd(value);setOffset(0);}} max={today} testId="share-period-end"/>
      </> : null}
    </section>
    {report.error ? <Alert>{report.error.message}</Alert> : null}
    {!bounds && !report.error ? <Alert tone="warn">بازهٔ معتبر تا 31 روز انتخاب کنید.</Alert> : null}
    {report.loading ? <p role="status" className="ds-hint">در حال دریافت گزارش…</p> : null}
    {report.data && !report.error && !report.loading && bounds ? <section className="ds-card space-y-3 p-4">
      <p className="ds-hint">این ارقام سهم ثبت‌شده‌اند. وضعیت پرداخت به درمانگر در این گزارش نمایش داده نمی‌شود.</p>
      {rows.length ? <>
        <div className="overflow-x-auto"><table className="w-full text-start text-sm">
          <thead><tr>{HEADINGS.map(label=><th className="p-2 text-start" key={label}>{label}</th>)}</tr></thead>
          <tbody>{output.map((cells,index)=><tr className="border-t border-[var(--ds-border)]" key={index}>
            {cells.map((cell,column)=><td className="p-2 tabular-nums" key={column}>{column<3 ? cell : number.format(BigInt(cell))}</td>)}
          </tr>)}</tbody>
        </table></div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="subtle" onClick={()=>download([HEADINGS,...output],"practitioner-shares-irr.csv")}>CSV صفحه</Button>
          <Button size="sm" variant="subtle" loading={exporting} disabled={exporting}
            onClick={()=>void exportRange()}>CSV کل بازه</Button>
          <Button size="sm" variant="subtle" onClick={()=>setPrintError(!printReport(
            [{title:"سهم‌های این صفحه",headings:HEADINGS,rows:output}],
            `${formatJalaliFromTehranYmd(bounds.firstDay)} تا ${formatJalaliFromTehranYmd(end)}`,"گزارش سهم درمانگران"))}>چاپ صفحه</Button>
        </div>
      </> : <p className="ds-hint">سهمی برای فیلترهای انتخابی ثبت نشده است.</p>}
      {printError ? <Alert>مرورگر پنجرهٔ چاپ را مسدود کرد.</Alert> : null}
      {exportError ? <Alert>{exportError}</Alert> : null}
      {offset || report.data.has_more ? <div className="flex gap-2">
        <Button size="sm" variant="ghost" disabled={!offset} onClick={()=>setOffset(offset-LIMIT)}>صفحهٔ قبل</Button>
        <Button size="sm" variant="ghost" disabled={!report.data.has_more} onClick={()=>setOffset(offset+LIMIT)}>صفحهٔ بعد</Button>
      </div> : null}
    </section> : null}
    {bounds ? <RealizationMovements key={buildQuery(filters)} filters={filters}
      period={`${formatJalaliFromTehranYmd(bounds.firstDay)} تا ${formatJalaliFromTehranYmd(end)}`} /> : null}
  </main>;
}
