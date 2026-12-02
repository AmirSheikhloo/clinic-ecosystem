"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { useToast } from "@/components/feedback/Toast";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { apiJson } from "@/lib/api";
import { formatJalaliDateTime } from "@/lib/format/jalali";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { download, printReport } from "@/features/finance/FinancePerformance";

const kinds = [
  {value:"GENERAL",label:"توضیح نوبت"},
  {value:"DELAY",label:"تأخیر"},
  {value:"REQUEST",label:"درخواست بیمار"},
  {value:"FOLLOW_UP",label:"مراجعهٔ بعدی"},
];
type Note = {id:string;note_kind:string;body:string|null;author_name:string;created_at_utc:string;
  show_in_report:boolean;retracted_at_utc:string|null;retraction_reason:string|null;can_retract:boolean};
const kindLabel = (kind: string) => kinds.find(option=>option.value===kind)?.label ?? "یادداشت";

export function AppointmentNotes({appointmentId,onChanged}: {appointmentId:string;onChanged:()=>void}) {
  const [open,setOpen] = useState(false);
  const [report,setReport] = useState(false);
  const [kind,setKind] = useState("GENERAL");
  const [body,setBody] = useState("");
  const [include,setInclude] = useState(false);
  const [retract,setRetract] = useState<string>();
  const [reason,setReason] = useState("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const toast = useToast();
  const intent = useIdempotencyKey();
  const url = `/api/v1/appointments/${appointmentId}/operational-notes`;
  const query = useApiQuery<{items:Note[];can_add:boolean}>(open ? url+(report?"?report_only=true":"") : null,
    "بارگذاری یادداشت‌های نوبت ناموفق بود");
  const ready = query.data && !query.loading && !query.refreshing && !query.error;
  const rows = ready ? query.data?.items ?? [] : [];

  async function save(target?: string) {
    const payload = target ? {reason:reason.trim()} : {note_kind:kind,body:body.trim(),show_in_report:include};
    if (busy || (target ? !reason.trim() : !body.trim())) return;
    setBusy(true);
    setError("");
    try {
      const result = await apiJson(target ? url+"/"+target+"/retract" : url, {
        method:"POST",body:payload,idempotencyKey:intent.keyFor({target,payload}),fallbackMessage:"ثبت تغییر یادداشت ناموفق بود",
      });
      if (!result.ok) {setError(result.message);return;}
      intent.reset();
      if (target) {setReason("");setRetract(undefined);}
      else {setBody("");setInclude(false);}
      toast.success(target ? "یادداشت پس گرفته شد" : "یادداشت نوبت ثبت شد");
      query.reload();
      onChanged();
    } finally {setBusy(false);}
  }

  function reportOutput(print: boolean) {
    const headings = ["نوع یادداشت","متن","نویسنده","تاریخ ثبت"];
    const output = rows.map(row=>[kindLabel(row.note_kind),row.body ?? "",row.author_name,formatJalaliDateTime(row.created_at_utc)]);
    if (print) {
      if (!printReport([{title:"یادداشت‌های مجاز",headings,rows:output}],"","گزارش یادداشت‌های نوبت",""))
        setError("مرورگر پنجرهٔ چاپ را مسدود کرد.");
    } else download([headings,...output],"appointment-notes.csv");
  }

  return <section className="space-y-3 border-t border-[var(--ds-border)] pt-3" data-testid="appointment-notes">
    <Button size="sm" variant="subtle" icon="edit" aria-expanded={open} data-testid="appointment-notes-toggle"
      onClick={()=>setOpen(!open)}>یادداشت نوبت</Button>
    {open ? <>
      <Button size="sm" variant="ghost" aria-pressed={report} disabled={busy} onClick={()=>{setReport(!report);setError("");}}>
        {report ? "همهٔ یادداشت‌ها" : "یادداشت‌های قابل گزارش"}
      </Button>
      {query.loading || query.refreshing ? <p className="ds-hint" role="status">در حال دریافت یادداشت‌ها…</p> : null}
      {query.error || error ? <Alert>{query.error?.message ?? error}</Alert> : null}
      {ready && !rows.length ? <p className="ds-hint">یادداشتی ثبت نشده است.</p> : null}
      {rows.length ? <ul className="divide-y divide-[var(--ds-border)]" data-testid="appointment-note-list">
        {rows.map(row=><li key={row.id} className="space-y-2 py-2 text-sm" data-testid="appointment-note-row">
          <p className="ds-hint">{kindLabel(row.note_kind)} · {row.author_name} · {formatJalaliDateTime(row.created_at_utc)}</p>
          {row.body ? <p className="whitespace-pre-wrap break-words">{row.body}</p> : null}
          {row.retracted_at_utc ? <p className="ds-hint">پس‌گرفته‌شده · {formatJalaliDateTime(row.retracted_at_utc)}
            {row.retraction_reason ? ` · ${row.retraction_reason}` : ""}</p> : null}
          {!report && row.can_retract && retract !== row.id ? <Button size="sm" variant="ghost" disabled={busy}
            onClick={()=>{setRetract(row.id);setReason("");}} data-testid="appointment-note-retract">پس‌گرفتن</Button> : null}
          {!report && retract === row.id ? <form className="flex flex-wrap items-end gap-2"
            onSubmit={event=>{event.preventDefault();void save(row.id);}}>
            <label className="text-sm">دلیل پس‌گرفتن<input className="ds-input mt-1" maxLength={200} disabled={busy}
              value={reason} onChange={event=>setReason(event.target.value)} data-testid="appointment-note-reason" /></label>
            <Button type="submit" variant="danger" loading={busy} disabled={!reason.trim() || busy}
              data-testid="appointment-note-confirm-retract">تأیید پس‌گرفتن</Button>
            <Button variant="cancel" disabled={busy} onClick={()=>setRetract(undefined)}>انصراف</Button>
          </form> : null}
        </li>)}
      </ul> : null}
      {report && rows.length ? <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="subtle" onClick={()=>reportOutput(false)}>CSV یادداشت‌ها</Button>
        <Button size="sm" variant="subtle" onClick={()=>reportOutput(true)}>چاپ یادداشت‌ها</Button>
      </div> : null}
      {!report && ready && query.data?.can_add ? <form className="grid gap-3"
        onSubmit={event=>{event.preventDefault();void save();}}>
        <SelectMenu label="نوع یادداشت نوبت" value={kind} onChange={setKind} options={kinds} disabled={busy} />
        <label className="text-sm">متن یادداشت<textarea className="ds-input mt-1 min-h-20" maxLength={2000}
          value={body} onChange={event=>setBody(event.target.value)} disabled={busy} data-testid="appointment-note-body" /></label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={include}
          onChange={event=>setInclude(event.target.checked)} disabled={busy} /> نمایش در گزارش مجاز نوبت</label>
        <Button type="submit" className="justify-self-start" loading={busy} disabled={!body.trim() || busy}
          data-testid="appointment-note-save">ثبت یادداشت نوبت</Button>
      </form> : null}
    </> : null}
  </section>;
}
