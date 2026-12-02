"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { useToast } from "@/components/feedback/Toast";
import { JalaliDateField } from "@/components/forms/jalali/JalaliDateField";
import { useSession } from "@/components/session/SessionProvider";
import { Button } from "@/components/ui/Button";
import { apiJson } from "@/lib/api";
import { formatJalaliDateTime, formatJalaliFromTehranYmd } from "@/lib/format/jalali";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";

type Encounter = {
  notes: {id:string;body:string|null;follow_up_date:string|null;created_at_utc:string}[];
  history: {appointment_id:string;service_name:string;occurred_at_utc:string}[];
  courses: {id:string;service_name:string;related_completed_sessions:number;aggregate_version:number;can_record:boolean}[];
};

export function ClinicalEncounter({appointmentId,status}: {appointmentId:string;status:string}) {
  const {can} = useSession();
  const toast = useToast();
  const intent = useIdempotencyKey();
  const [open,setOpen] = useState(false);
  const [note,setNote] = useState("");
  const [date,setDate] = useState("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState<string>();
  const [sessionError,setSessionError] = useState<string>();
  const [recording,setRecording] = useState<string>();
  const url = `/api/v1/appointments/${appointmentId}/clinical-encounter`;
  const query = useApiQuery<Encounter>(open ? url : null,"بارگذاری سوابق درمانی ناموفق بود");
  const canWrite = can(P.practitionerClinicalWrite) && ["CHECKED_IN", "COMPLETED"].includes(status);

  async function save() {
    if (!canWrite || busy || (!note.trim() && !date)) return;
    setBusy(true);
    setError(undefined);
    const body = {body:note.trim()||null,follow_up_date:date||null};
    const result = await apiJson(url+"/notes",{method:"POST",body,idempotencyKey:intent.keyFor(body),fallbackMessage:"ثبت یادداشت درمانی ناموفق بود"});
    setBusy(false);
    if (!result.ok) {setError(result.message);return;}
    intent.reset();
    setNote("");setDate("");
    toast.success("یادداشت درمانی ثبت شد");
    query.reload();
  }

  async function recordSession(course:Encounter["courses"][number]) {
    if (!canWrite || status !== "COMPLETED" || recording || !course.can_record) return;
    setRecording(course.id);
    setSessionError(undefined);
    const body = {course_id:course.id,expected_version:course.aggregate_version};
    const result = await apiJson<{next_suggested_date:string}>(url+"/session",{
      method:"POST",body,idempotencyKey:intent.keyFor(body),fallbackMessage:"ثبت جلسهٔ درمانی ناموفق بود",
    });
    setRecording(undefined);
    if (!result.ok) {setSessionError(result.message);query.reload();return;}
    intent.reset();
    toast.success(`جلسه ثبت شد · پیشنهاد مراجعهٔ بعدی ${formatJalaliFromTehranYmd(result.data.next_suggested_date)}`);
    query.reload();
  }

  return <section className="space-y-3 border-t border-[var(--ds-border)] pt-3" data-testid="clinical-encounter">
    <Button size="sm" variant="subtle" aria-expanded={open} onClick={()=>setOpen(!open)} data-testid="clinical-encounter-toggle">سوابق درمانی مرتبط</Button>
    {open ? <>
      {query.loading ? <p role="status" className="ds-hint">در حال دریافت سوابق مرتبط…</p> : null}
      {query.error ? <div className="space-y-2"><Alert>{query.error.message}</Alert><Button size="sm" variant="ghost" onClick={query.reload}>تلاش دوباره</Button></div> : null}
      {query.data && !query.error ? <>
        <p className="ds-hint">سوابق نوبت‌های مرتبط و یادداشت‌های ثبت‌شده با حساب شما.</p>
        {query.data.history.length ? <ul className="space-y-1 text-sm" data-testid="clinical-service-history">{query.data.history.map(item =>
          <li key={item.appointment_id}>{item.service_name} · {formatJalaliDateTime(item.occurred_at_utc)}</li>)}</ul> : null}
        {query.data.courses.length ? <ul className="divide-y divide-[var(--ds-border)] text-sm" data-testid="clinical-course-progress">{query.data.courses.map(course =>
          <li key={course.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span>{course.service_name} · {course.related_completed_sessions} جلسهٔ مرتبط تکمیل شده</span>
            {canWrite && status==="COMPLETED" && course.can_record ? <Button size="sm" variant="subtle"
              onClick={()=>void recordSession(course)} loading={recording===course.id} disabled={!!recording}>ثبت جلسه از این نوبت</Button> : null}
          </li>)}</ul> : null}
        {sessionError ? <Alert>{sessionError}</Alert> : null}
        {query.data.notes.length ? <ul className="divide-y divide-[var(--ds-border)]" data-testid="clinical-notes">{query.data.notes.map(item =>
          <li key={item.id} className="space-y-1 py-2"><p className="ds-hint">{formatJalaliDateTime(item.created_at_utc)}</p>
            {item.body ? <p className="whitespace-pre-wrap break-words text-sm">{item.body}</p> : null}
            {item.follow_up_date ? <p className="ds-hint">پیشنهاد مراجعهٔ بعدی · {formatJalaliFromTehranYmd(item.follow_up_date)}</p> : null}
          </li>)}</ul> : <p className="ds-hint">یادداشتی ثبت نشده است.</p>}
        {canWrite ? <form className="grid gap-3" onSubmit={event=>{event.preventDefault();void save();}}>
          <label className="text-sm">یادداشت یا اقدام درمانی<textarea className="ds-input mt-1 min-h-20" maxLength={2000} value={note} onChange={event=>setNote(event.target.value)} disabled={busy} data-testid="clinical-note-body" /></label>
          <JalaliDateField label="پیشنهاد مراجعهٔ بعدی" value={date} onChange={setDate} disabled={busy} allowClear testId="clinical-note-follow-up" />
          {error ? <Alert>{error}</Alert> : null}
          <Button className="justify-self-start" type="submit" disabled={busy||(!note.trim()&&!date)} loading={busy} data-testid="clinical-note-save">ثبت در سابقهٔ درمانی</Button>
        </form> : null}
      </> : null}
    </> : null}
  </section>;
}
