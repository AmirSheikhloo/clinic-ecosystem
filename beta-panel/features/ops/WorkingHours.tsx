"use client";

import Link from "next/link";
import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { useToast } from "@/components/feedback/Toast";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { JalaliDateField } from "@/components/forms/jalali/JalaliDateField";
import { Button } from "@/components/ui/Button";
import { Pagination } from "@/components/ui/Pagination";
import { apiJson, buildQuery } from "@/lib/api";
import { normalizeInputDigits } from "@/lib/format/digits";
import { formatJalaliDateTime, formatJalaliFromTehranYmd } from "@/lib/format/jalali";
import { tehranTodayYmd, tehranYmdOf } from "@/lib/tehran";
import { useApiQuery } from "@/lib/use-api-query";

type Window = { start: string; end: string };
type Plans = Record<string, Window[]>;
type Schedule = { department_id: string | null; practitioner_resource_id: string | null; weekly: Plans | null; exceptions: Plans; version: number };
type Config = { schedules: Schedule[]; practitioners: { id: string; resource_name: string }[]; departments: {id:string;department_name:string}[] };
type Affected = { items: { id: string; service_name: string; start: string; scopes: string[] }[]; total: number };
const route = "/api/v1/ops/working-hours";
const weekdayOptions = ["شنبه", "یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه"].map((label, index) => ({label, value: String((index+5)%7)}));
const scopeNames: Record<string, string> = { clinic: "کلینیک", department: "بخش", practitioner: "درمانگر" };
const clock = /^(?:(?:[01][0-9]|2[0-3]):[0-5][0-9]|24:00)$/;

export function WorkingHours({ refresh }: { refresh: number }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("clinic");
  const [offset, setOffset] = useState(0);
  const config = useApiQuery<Config>(open ? route : null, "دریافت ساعات کاری ناموفق بود", refresh);
  const affected = useApiQuery<Affected>(open ? route + "/affected" + buildQuery({offset,limit:25}) : null, "دریافت نوبت‌های خارج از ساعات کاری ناموفق بود", refresh);
  const [kind, id] = selected.split(":");
  const selectedSchedule = config.data?.schedules.find(schedule => kind === "department" ? schedule.department_id === id
    : kind === "practitioner" ? schedule.practitioner_resource_id === id : !schedule.department_id && !schedule.practitioner_resource_id);
  return <section className="space-y-3" data-testid="working-hours">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="ds-section-title">ساعات کاری و تعطیلات</h2>
      <Button size="sm" variant="subtle" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="working-hours-toggle">{open ? "بستن تنظیمات" : "تنظیم ساعات کاری"}</Button>
    </div>
    {open ? <>
      {config.loading ? <p role="status" className="ds-hint">در حال دریافت برنامهٔ کاری…</p> : null}
      {config.error ? <Alert>{config.error.message}</Alert> : null}
      {config.data && !config.error ? <div className="ds-card space-y-4 p-4">
        <SelectMenu label="دامنهٔ برنامه" value={selected} onChange={setSelected} searchable testId="working-hours-scope" options={[
          {value:"clinic",label:"کل کلینیک"},
          ...config.data.departments.map(row => ({value:"department:"+row.id,label:"بخش · "+row.department_name})),
          ...config.data.practitioners.map(row => ({value:"practitioner:"+row.id,label:"درمانگر · "+row.resource_name})),
        ]} />
        <WorkingHoursForm key={selected+":"+(selectedSchedule?.version ?? 0)} scope={selected} schedule={selectedSchedule}
          onSaved={() => { setOffset(0); config.reload(); affected.reload(); }} />
      </div> : null}
      <div className="ds-card space-y-2 p-4" data-testid="working-hours-affected">
        <h3 className="ds-section-title">نوبت‌های خارج از ساعات فعلی در 31 روز آینده</h3>
        {affected.loading || affected.refreshing ? <p role="status" className="ds-hint">در حال بررسی نوبت‌ها…</p> : null}
        {affected.error ? <Alert>{affected.error.message}</Alert> : null}
        {affected.data && !affected.error && !affected.refreshing ? affected.data.total ? <>
          <p className="ds-hint">{affected.data.total} نوبت برای بازبینی</p>
          <ul className="divide-y divide-[var(--ds-border)]">{affected.data.items.map(row => <li key={row.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
            <span>{formatJalaliDateTime(row.start)} · {row.service_name} · {row.scopes.map(item => scopeNames[item]).join("، ")}</span>
            <Link href={`/appointments?view=list&date=${tehranYmdOf(row.start)}&open=${row.id}`} className="ds-btn ds-btn-subtle ds-btn-sm">جزئیات</Link>
          </li>)}</ul>
          <Pagination total={affected.data.total} limit={25} offset={offset} onOffsetChange={setOffset}/>
        </> : <p className="ds-hint">نوبتی برای بازبینی وجود ندارد.</p> : null}
      </div>
    </> : null}
  </section>;
}

function WorkingHoursForm({scope, schedule, onSaved}: {scope:string;schedule?:Schedule;onSaved:()=>void}) {
  const [weekly, setWeekly] = useState<Plans | null>(schedule?.weekly ?? null);
  const [exceptions, setExceptions] = useState<Plans>(schedule?.exceptions ?? {});
  const [day, setDay] = useState("5");
  const [exceptionDate, setExceptionDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const toast = useToast();
  const valid = [...Object.values(weekly ?? {}), ...Object.values(exceptions)].every(windows => windows.every(item => clock.test(item.start) && clock.test(item.end) && item.start < item.end));

  async function save() {
    if (busy || !valid) return;
    setBusy(true);
    setError(undefined);
    const [kind, id] = scope.split(":");
    const result = await apiJson(route, { method:"PUT", body:{department_id:kind==="department"?id:null,
      practitioner_resource_id:kind==="practitioner"?id:null, weekly, exceptions, expected_version:schedule?.version ?? 0},
      fallbackMessage:"ذخیرهٔ ساعات کاری ناموفق بود" });
    setBusy(false);
    if (!result.ok) {
      if (result.status===412) { toast.failure("برنامه توسط کاربر دیگر تغییر کرده است. آخرین نسخه بارگذاری شد."); onSaved(); }
      else setError(result.message);
      return;
    }
    toast.success("ساعات کاری ذخیره شد");
    onSaved();
  }

  return <form className="grid gap-4" onSubmit={event => {event.preventDefault(); void save();}}>
    <SelectMenu label="ساعات تکرارشونده" value={weekly===null ? "inherit" : "custom"} disabled={busy}
      onChange={value => setWeekly(value==="inherit"?null:{})} testId="working-hours-mode" options={[
        {value:"inherit",label:"بدون محدودیت هفتگی در این دامنه"}, {value:"custom",label:"برنامهٔ هفتگی اختصاصی"},
      ]} />
    {weekly!==null ? <div className="space-y-3">
      <p className="ds-hint">روزهای بدون بازه در برنامهٔ اختصاصی تعطیل‌اند.</p>
      <SelectMenu label="روز هفته" value={day} options={weekdayOptions} onChange={setDay} testId="working-hours-weekday" />
      <WindowsEditor windows={weekly[day] ?? []} disabled={busy} onChange={windows => setWeekly({...weekly,[day]:windows})} testId="weekly-hours" />
    </div> : null}
    <div className="space-y-3 border-t border-[var(--ds-border)] pt-3">
      <JalaliDateField label="تعطیلی، مرخصی یا ساعت استثنایی" value={exceptionDate} onChange={setExceptionDate} min={tehranTodayYmd()} disabled={busy} testId="working-hours-exception" />
      {exceptionDate ? <div className="space-y-2">
        {exceptions[exceptionDate] ? <><WindowsEditor windows={exceptions[exceptionDate]} disabled={busy} onChange={windows => setExceptions({...exceptions,[exceptionDate]:windows})} testId="exception-hours" />
          <Button size="sm" variant="cancel" disabled={busy} onClick={() => setExceptions(Object.fromEntries(Object.entries(exceptions).filter(([date])=>date!==exceptionDate)))}>حذف استثنا</Button></>
          : <Button size="sm" variant="subtle" disabled={busy} onClick={() => setExceptions({...exceptions,[exceptionDate]:[]})} data-testid="working-hours-add-exception">ثبت استثنا برای تاریخ انتخاب‌شده</Button>}
      </div> : null}
      {Object.keys(exceptions).length ? <ul className="flex flex-wrap gap-2">{Object.keys(exceptions).sort().map(date => <li key={date}>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setExceptionDate(date)}>{formatJalaliFromTehranYmd(date)} · {exceptions[date].length ? "ساعت ویژه" : "تعطیل"}</Button>
      </li>)}</ul> : null}
    </div>
    {error ? <Alert>{error}</Alert> : null}
    <Button className="justify-self-start" type="submit" loading={busy} disabled={busy || !valid} data-testid="working-hours-save">ذخیرهٔ برنامه</Button>
  </form>;
}

function WindowsEditor({windows, onChange, disabled, testId}: {windows:Window[];onChange:(value:Window[])=>void;disabled:boolean;testId:string}) {
  function update(index:number, field:keyof Window, value:string) {
    onChange(windows.map((item, position) => position===index ? {...item,[field]:normalizeInputDigits(value)} : item));
  }
  return <div className="space-y-2" data-testid={testId}>
    {windows.length ? windows.map((item,index) => <div key={index} className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[1fr_1fr_auto]">
      <label className="text-sm">شروع بازه {index+1}<input className="ds-input mt-1" dir="ltr" inputMode="text" placeholder="09:00" value={item.start} maxLength={5} disabled={disabled} onChange={event=>update(index,"start",event.target.value)} /></label>
      <label className="text-sm">پایان بازه {index+1}<input className="ds-input mt-1" dir="ltr" inputMode="text" placeholder="12:00" value={item.end} maxLength={5} disabled={disabled} onChange={event=>update(index,"end",event.target.value)} /></label>
      <Button size="sm" variant="danger" disabled={disabled} onClick={()=>onChange(windows.filter((_,position)=>position!==index))}>حذف بازه</Button>
    </div>) : <p className="ds-hint">تعطیل</p>}
    <Button size="sm" variant="subtle" disabled={disabled || windows.length>=8} onClick={()=>onChange([...windows,{start:"09:00",end:"12:00"}])}>افزودن بازه</Button>
  </div>;
}
