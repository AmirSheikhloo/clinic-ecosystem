"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { useToast } from "@/components/feedback/Toast";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { JalaliDateField } from "@/components/forms/jalali/JalaliDateField";
import { useSession } from "@/components/session/SessionProvider";
import { Button } from "@/components/ui/Button";
import { apiJson } from "@/lib/api";
import { formatJalaliDateTime, formatJalaliFromTehranYmd } from "@/lib/format/jalali";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { useFullReportExport } from "@/features/finance/use-full-report-export";
import { NotePages, NoteSearch, useNoteSearch } from "./NoteSearch";

type Encounter = {
  can_write_note?: boolean;
  has_more: boolean;
  notes: {id:string;appointment_id:string;body:string|null;follow_up_date:string|null;created_at_utc:string;shared_course_id:string|null;
    can_retract:boolean;retracted_at_utc:string|null;retraction_reason:string|null}[];
  history: {appointment_id:string;service_name:string;occurred_at_utc:string}[];
  courses: {id:string;service_name:string;related_completed_sessions:number;aggregate_version:number;can_record:boolean;
    planned_sessions:number|null;completed_sessions:number|null;course_status:string|null;
    next_suggested_date:string|null;can_share_notes:boolean}[];
};
const courseStatuses: Record<string,string> = {
  ACTIVE:"فعال", PAUSED:"متوقف", REASSESSMENT_REQUIRED:"نیازمند بازبینی",
  COMPLETED:"تکمیل‌شده", TERMINATED:"خاتمه‌یافته",
};

export function ClinicalEncounter({appointmentId, appointmentStatus}: {appointmentId:string; appointmentStatus:string}) {
  const {can} = useSession();
  const toast = useToast();
  const intent = useIdempotencyKey();
  const [open,setOpen] = useState(false);
  const [note,setNote] = useState("");
  const [date,setDate] = useState("");
  const [sharedCourse,setSharedCourse] = useState("");
  const [includeInReport,setIncludeInReport] = useState(false);
  const [reportOnly,setReportOnly] = useState(false);
  const [retraction,setRetraction] = useState<string>();
  const [reason,setReason] = useState("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState<string>();
  const [sessionError,setSessionError] = useState<string>();
  const [recording,setRecording] = useState<string>();
  const url = `/api/v1/appointments/${appointmentId}/clinical-encounter`;
  const search = useNoteSearch(url,reportOnly);
  const query = useApiQuery<Encounter>(open ? search.path : null,"بارگذاری سوابق درمانی ناموفق بود");
  const canWrite = can(P.practitionerClinicalWrite) && query.data?.can_write_note === true;

  async function save() {
    if (!canWrite || busy || (!note.trim() && !date)) return;
    setBusy(true);
    setError(undefined);
    const body = {body:note.trim()||null,follow_up_date:date||null,shared_course_id:sharedCourse||null,show_in_report:includeInReport};
    const result = await apiJson(url+"/notes",{method:"POST",body,idempotencyKey:intent.keyFor(body),fallbackMessage:"ثبت یادداشت درمانی ناموفق بود"});
    setBusy(false);
    if (!result.ok) {setError(result.message);return;}
    intent.reset();
    setNote("");setDate("");setSharedCourse("");setIncludeInReport(false);
    toast.success("یادداشت درمانی ثبت شد");
    query.reload();
  }

  async function retract(item:Encounter["notes"][number]) {
    if (!canWrite || !item.can_retract || busy || !reason.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      const body = {reason:reason.trim()};
      const result = await apiJson(`/api/v1/appointments/${item.appointment_id}/clinical-encounter/notes/${item.id}/retract`,{
        method:"POST",body,idempotencyKey:intent.keyFor({id:item.id,body}),fallbackMessage:"پس‌گرفتن یادداشت درمانی ناموفق بود",
      });
      if (!result.ok) {setError(result.message);return;}
      intent.reset();
      setReason("");setRetraction(undefined);
      toast.success("یادداشت درمانی پس گرفته شد");
      query.reload();
    } finally {setBusy(false);}
  }

  const reportExport = useFullReportExport<Encounter>(search.exportPath,{
    headings:["تاریخ ثبت","مخاطب","یادداشت","پیشنهاد مراجعهٔ بعدی"],
    output:data=>data.notes.map(item=>[
      formatJalaliDateTime(item.created_at_utc),item.shared_course_id?"تیم درمان":"خصوصی",item.body??"",
      item.follow_up_date ? formatJalaliFromTehranYmd(item.follow_up_date) : "",
    ]),
    filename:"clinical-notes.csv",section:"یادداشت‌های مجاز درمانی",title:"گزارش درمانی",unit:"",
  });

  async function recordSession(course:Encounter["courses"][number]) {
    if (!canWrite || appointmentStatus !== "COMPLETED" || recording || !course.can_record) return;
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
      <Button size="sm" variant="ghost" aria-pressed={reportOnly} disabled={busy}
        onClick={()=>{setReportOnly(!reportOnly);search.setOffset(0);setError(undefined);}}>
        {reportOnly ? "بازگشت به پروندهٔ مرتبط" : "یادداشت‌های بالینی قابل گزارش"}
      </Button>
      <NoteSearch search={search} disabled={busy || reportExport.busy} />
      {query.loading || query.refreshing ? <p role="status" className="ds-hint">در حال دریافت سوابق مرتبط…</p> : null}
      {query.error ? <div className="space-y-2"><Alert>{query.error.message}</Alert><Button size="sm" variant="ghost" onClick={query.reload}>تلاش دوباره</Button></div> : null}
      {query.data && !query.error && !query.refreshing ? <>
        <p className="ds-hint">سوابق نوبت‌های مرتبط، یادداشت‌های خصوصی شما و یادداشت‌های مشترک مجاز تیم درمان.</p>
        {query.data.history.length ? <ul className="space-y-1 text-sm" data-testid="clinical-service-history">{query.data.history.map(item =>
          <li key={item.appointment_id}>{item.service_name} · {formatJalaliDateTime(item.occurred_at_utc)}</li>)}</ul> : null}
        {query.data.courses.length ? <ul className="divide-y divide-[var(--ds-border)] text-sm" data-testid="clinical-course-progress">{query.data.courses.map(course =>
          <li key={course.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="space-y-1">
              <p>{course.service_name} · {course.related_completed_sessions} جلسهٔ مرتبط با شما</p>
              {course.planned_sessions !== null && course.completed_sessions !== null ? <p>
                {course.planned_sessions} برنامه‌ریزی‌شده · {course.completed_sessions} انجام‌شده · {
                  Math.max(0,course.planned_sessions-course.completed_sessions)
                } باقی‌مانده · {courseStatuses[course.course_status ?? ""] ?? "نامشخص"}
              </p> : null}
              {course.next_suggested_date ? <p className="ds-hint">پیشنهاد مراجعهٔ بعدی · {
                formatJalaliFromTehranYmd(course.next_suggested_date)
              }</p> : null}
            </div>
            {canWrite && appointmentStatus==="COMPLETED" && course.can_record ? <Button size="sm" variant="subtle"
              onClick={()=>void recordSession(course)} loading={recording===course.id} disabled={!!recording}>ثبت جلسه از این نوبت</Button> : null}
          </li>)}</ul> : null}
        {sessionError ? <Alert>{sessionError}</Alert> : null}
        {query.data.notes.length ? <ul className="divide-y divide-[var(--ds-border)]" data-testid="clinical-notes">{query.data.notes.map(item =>
          <li key={item.id} className="space-y-1 py-2"><p className="ds-hint">{formatJalaliDateTime(item.created_at_utc)}
            {item.shared_course_id ? " · مشترک تیم درمان" : " · خصوصی"}</p>
            {item.body ? <p className="whitespace-pre-wrap break-words text-sm">{item.body}</p> : null}
            {item.follow_up_date ? <p className="ds-hint">پیشنهاد مراجعهٔ بعدی · {formatJalaliFromTehranYmd(item.follow_up_date)}</p> : null}
            {item.retracted_at_utc ? <p className="ds-hint">پس‌گرفته‌شده · {item.retraction_reason}</p> : null}
            {!reportOnly && canWrite && item.can_retract && retraction!==item.id ? <Button size="sm" variant="ghost"
              onClick={()=>{setRetraction(item.id);setReason("");}} data-testid="clinical-note-retract">پس‌گرفتن</Button> : null}
            {!reportOnly && retraction===item.id ? <form className="flex flex-wrap items-end gap-2"
              onSubmit={event=>{event.preventDefault();void retract(item);}}>
              <label className="text-sm">دلیل پس‌گرفتن<input className="ds-input mt-1" maxLength={200} disabled={busy} value={reason}
                onChange={event=>setReason(event.target.value)} data-testid="clinical-note-retraction-reason" /></label>
              <Button variant="danger" type="submit" disabled={!reason.trim()||busy} loading={busy}
                data-testid="clinical-note-confirm-retraction">تأیید پس‌گرفتن</Button>
              <Button variant="cancel" disabled={busy} onClick={()=>setRetraction(undefined)}>انصراف</Button>
            </form> : null}
          </li>)}</ul> : <p className="ds-hint">{search.term ? "یادداشت منطبقی پیدا نشد." : "یادداشتی ثبت نشده است."}</p>}
        <NotePages search={search} hasMore={query.data.has_more} disabled={reportExport.busy} />
        {reportOnly && !query.refreshing && query.data.notes.length ? <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="subtle" disabled={reportExport.busy} onClick={()=>void reportExport.run(false)}>CSV یادداشت‌های بالینی</Button>
          <Button size="sm" variant="subtle" disabled={reportExport.busy} onClick={()=>void reportExport.run(true)}>چاپ یادداشت‌های بالینی</Button>
        </div> : null}
        {error || reportExport.error ? <Alert>{error || reportExport.error}</Alert> : null}
        {canWrite && !reportOnly ? <form className="grid gap-3" onSubmit={event=>{event.preventDefault();void save();}}>
          <label className="text-sm">یادداشت یا اقدام درمانی<textarea className="ds-input mt-1 min-h-20" maxLength={2000} value={note} onChange={event=>setNote(event.target.value)} disabled={busy} data-testid="clinical-note-body" /></label>
          <JalaliDateField label="پیشنهاد مراجعهٔ بعدی" value={date} onChange={setDate} disabled={busy} allowClear testId="clinical-note-follow-up" />
          {query.data.courses.some(course=>course.can_share_notes) ? <SelectMenu label="مخاطب یادداشت"
            value={sharedCourse} onChange={setSharedCourse} disabled={busy} testId="clinical-note-audience"
            options={[{value:"",label:"خصوصی"}, ...query.data.courses.filter(course=>course.can_share_notes).map(course=>({
              value:course.id,label:`تیم درمان · ${course.service_name} · ${course.id.slice(0,8)}`,
            }))]} /> : null}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={includeInReport} disabled={busy}
            onChange={event=>setIncludeInReport(event.target.checked)} /> نمایش در گزارش بالینی مجاز</label>
          <Button className="justify-self-start" type="submit" disabled={busy||(!note.trim()&&!date)} loading={busy} data-testid="clinical-note-save">ثبت در سابقهٔ درمانی</Button>
        </form> : null}
      </> : null}
    </> : null}
  </section>;
}
