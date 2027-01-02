"use client";
import { useState, useEffect } from "react";
import { JalaliDateTimeField } from "@/components/forms/jalali/JalaliDateTimeField";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { jalaliParts, jalaliMonthLength, shiftJalaliMonth } from "@/lib/calendar/jalali-grid";
import { shiftTehranYmd } from "@/lib/tehran";
import { useApiQuery } from "@/lib/use-api-query";
import type { DraftServiceLine, Availability } from "./types";
import { VisitClock } from "./VisitClock";

function proposed(line: DraftServiceLine, n: number) {
  const anchor = line.localStart.slice(0, 10);
  const delta = n * (line.interval?.value ?? 7);
  let day = shiftTehranYmd(anchor, delta);
  if (line.interval?.kind === "JALALI_CALENDAR_MONTH") {
    const start = shiftJalaliMonth(anchor, delta);
    day = shiftTehranYmd(start, Math.min(jalaliParts(anchor).jd, jalaliMonthLength(start)) - 1);
  }
  return day + line.localStart.slice(10);
}

function FutureVisit({
  line,
  value,
  change,
  index,
  provider, setProvider, previous,
}: {
  setProvider:(id:string)=>void;previous:string;
  line: DraftServiceLine;
  value: string;
  change: (v: string) => void;
  index: number;
  provider?: string;
}) {
  const [day, keep] = useState(value.slice(0, 10));
  const date = value.slice(0, 10) || day;
  if (date !== day) keep(date);
  const params = new URLSearchParams({ day: date });
  if (line.departmentId) params.set("department", line.departmentId);
  if (provider) params.set("provider", provider);
  if (value) params.set("clock", value.slice(11, 16));
  const q = useApiQuery<Availability>(
    "/api/v1/desk-policy/" + line.serviceId + "?" + params,
    "ظرفیت بررسی نشد",
    0,
    { keepPrevious: true },
  );
  const capped = q.data && q.data.mode !== "FREE";
  const full = capped && !q.data?.slots.some((s) => s.time === value.slice(11, 16) && s.available > 0);
  const invalid = !value || !provider || q.loading || value<=previous || !!q.error || q.stale || !q.data || full;
  return (
    <div className="planner-row">
      <b>نوبت بعدی {index+1}</b>
      <label>درمانگر
        <select className="ds-input" value={provider??""} disabled={line.sameProvider} onChange={e=>setProvider(e.target.value)}>
          <option value="">انتخاب درمانگر</option>
          {line.providers?.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <JalaliDateTimeField
        label={"نوبت آینده " + (index + 1)}
        testId={"future-" + index}
        value={value}
        onChange={change}
        compact hidePreview
        renderTime={(time, update) => (
          <VisitClock value={time} onChange={update} availability={q.data} disabled={false} />
        )}
      />
      {invalid && (
        <input
          required
          tabIndex={-1}
          aria-label="زمان نامعتبر"
          className="sr-only"
          value=""
          onChange={() => {}}
        />
      )}
      {!provider?<p role="alert">درمانگر را انتخاب کنید.</p>:!value?<p role="alert">تاریخ و ساعت را کامل کنید.</p>:value<=previous?<p role="alert">این نوبت باید بعد از {index?"نوبت قبلی":"جلسه اول"} باشد.</p>:q.error ? (
        <Button size="sm" onClick={q.reload}>
          بررسی مجدد ظرفیت
        </Button>
      ) : full ? (
        <p className="ds-field-error">ساعت دیگری انتخاب کنید.</p>
      ) : q.data?.warning ? (
        <p className="ds-hint planner-warning">این درمانگر در این ساعت برنامهٔ حضور ندارد. امکان ثبت دستی وجود دارد.</p>
      ) : null}
    </div>
  );
}
export function SessionPlanner({
  line,
  save,
  limit,
  provider,
  disabled,
  label,
  countTrigger,
  onTriggerHandled,
}: {
  label?:string;countTrigger?:number;onTriggerHandled?:()=>void;
  line: DraftServiceLine;
  save: (v: DraftServiceLine) => void;
  limit: number;
  provider?: string;
  disabled: boolean;
}) {
  const [paid,setPaid]=useState(0);
  const [draft, edit] = useState<{time:string;id:string}[] | null>(null);
  if (!line.course || line.appointmentId || !line.advance?.remaining) return null;
  const max = Math.max(0,Math.min(line.advance.remaining, limit));
  function rows(n:number) {
    return Array.from({length:n},(_,i)=>{
      const v=line.upcoming?.[i];
      return {time:v?.localStart??proposed(line,i+1),id:(line.sameProvider?provider:undefined)??v?.resourceIds?.find(id=>line.providers?.some(p=>p.id===id))??provider??""};
    });
  }
  const conflict = draft?.some((v, i) => !v.id || !v.time || v.time <= (i ? draft[i - 1].time : line.localStart));
  return (
    <>
      {countTrigger!==undefined&&<StartPlan count={countTrigger} open={n=>{
        edit(rows(Math.min(max,Math.max(n,line.upcoming?.length??0))));
        setPaid(Math.min(n,max));onTriggerHandled?.();
      }}/>}
      <Button
        size="sm"
        variant="ghost" icon="calendarClock" aria-label={label?"برنامه‌ریزی جلسات پیش از افزودن":"مدیریت جلسات"} data-tip="مدیریت جلسات"
        disabled={disabled||(!max&&!line.upcoming?.length)}
        onClick={()=>{setPaid(line.billAhead??0);edit(rows(line.upcoming?.length??0))}}
      >
        {label??""} {line.upcoming?.length || ""}
      </Button>
      <Dialog size="lg" open={!!draft} title="برنامه‌ریزی جلسات بعدی" onClose={() => edit(null)}>
        {draft && (
          <form
            className="session-planner text-sm"
            onSubmit={(e) => {
              e.preventDefault();e.stopPropagation();
              if (conflict || draft.length > max || disabled) return;
              if(paid>draft.length)return;
              save({
                ...line,
                billAhead:paid,
                course: line.course?.course_id
                  ? line.course
                  : { ...line.course, new_group: line.course?.new_group ?? crypto.randomUUID() },
                upcoming: draft.map(({time,id}) => ({ localStart:time, resourceIds:provider?line.resourceIds.map(r=>r===provider?id:r):[...line.resourceIds,id], key: crypto.randomUUID() })),
              });
              edit(null);
            }}
          >
            <p>{line.advance.some?"زمان هر نوبت را مشخص کنید و تعداد جلسات بعدی را که در همین فاکتور می‌آیند انتخاب کنید.":"برای جلسات بعد فقط زمان رزرو می‌شود. هزینه هر جلسه را روز مراجعه ثبت کنید."}</p>
            <label>
              تعداد نوبت‌های آینده
              <select
                className="ds-input"
                value={draft.length}
                onChange={(e) => {
                  setPaid(Math.min(paid,+e.target.value));
                  edit(Array.from({ length: +e.target.value }, (_, i) => draft[i] ?? {time:proposed(line, i + 1),id:provider??""}));
                }}
              >
                {Array.from({ length: Math.max(0, max) + 1 }, (_, i) => (
                  <option key={i} value={i}>
                    {i || "فقط نوبت فعلی"}
                  </option>
                ))}
              </select>
            </label>
            {line.advance.some&&draft.length>0&&<label>جلسات بعدی در فاکتور
              <select className="ds-input" aria-label="جلسات بعدی در فاکتور" value={paid} onChange={e=>setPaid(Number(e.target.value))}>
                {Array.from({length:draft.length+1},(_,i)=><option key={i} value={i}>{i?i+" جلسه بعدی":"فقط جلسه فعلی"}</option>)}
              </select>
              <small>{paid?("جلسه فعلی + "+paid+" جلسه بعدی"):"برای جلسات بعدی فعلاً فقط نوبت ثبت می‌شود."}</small>
            </label>}
            {max < line.advance.remaining && <p className="ds-hint">در هر گروه تا 20 نوبت قابل ثبت است.</p>}
            {draft.map((v, i) => (
              <FutureVisit
                key={i}
                line={line}
                index={i}
                provider={v.id}
                previous={i?draft[i-1].time:line.localStart}
                setProvider={id=>edit(draft.map((a,j)=>i===j?{...a,id}:a))}
                value={v.time}
                change={(x) => edit(draft.map((a, j) => (j === i ? {...a,time:x} : a)))}
              />
            ))}

            <Button type="submit" disabled={conflict || draft.length > max || disabled}>
              ذخیره برنامه در سبد
            </Button>
          </form>
        )}
      </Dialog>
    </>
  );
}

function StartPlan({count,open}:{count:number;open:(n:number)=>void}) {
  useEffect(()=>{open(count)},[open,count]);
  return null;
}
