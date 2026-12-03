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
import { NotePages, NoteSearch, useNoteSearch } from "@/features/appointments/NoteSearch";
import { useFullReportExport } from "./use-full-report-export";

type Source = { kind: string; id: string; occurred_at_utc: string };
type Note = { id: string; source_kind: string; source_id: string | null; body: string | null;
  author_name: string; created_at_utc: string; retracted_at_utc: string | null; retraction_reason: string | null };
const labels: Record<string,string> = {
  TERMS:"شرایط پرداخت", DISCOUNT:"تخفیف", REFUND:"استرداد",
  ALLOCATION:"تخصیص پرداخت", ADJUSTMENT:"اصلاح مالی", SHARE:"تعدیل سهم درمانگر",
};

export function InvoiceNotes({ invoiceId }: {invoiceId: string}) {
  const [open,setOpen] = useState(false);
  const [report,setReport] = useState(false);
  const [selection,setSelection] = useState("terms");
  const [text,setText] = useState("");
  const [include,setInclude] = useState(false);
  const [target,setTarget] = useState<string>();
  const [reason,setReason] = useState("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const toast = useToast();
  const intent = useIdempotencyKey();
  const url = `/api/v1/finance/invoices/${invoiceId}/operational-notes`;
  const search = useNoteSearch(url,report);
  const query = useApiQuery<{items:Note[];sources:Source[];can_write:boolean;has_more:boolean}>(open ? search.path : null,
    "بارگذاری یادداشت‌های مالی ناموفق بود");
  const ready = query.data && !query.loading && !query.refreshing && !query.error;
  const rows = ready ? query.data?.items ?? [] : [];
  const source = query.data?.sources.find(item => item.id === selection);

  async function save(retraction?: string) {
    if (busy || (retraction ? !reason.trim() : !text.trim() || (selection!=="terms" && !source))) return;
    const body = retraction ? {reason:reason.trim()} : {
      body:text.trim(),show_in_report:include,source_kind:source?.kind ?? "TERMS",source_id:source?.id ?? null,
    };
    setBusy(true);
    setError("");
    try {
      const result = await apiJson(retraction ? url+"/"+retraction+"/retract" : url,{
        method:"POST",body,idempotencyKey:intent.keyFor({retraction,body}),fallbackMessage:"ثبت یادداشت مالی ناموفق بود",
      });
      if (!result.ok) {setError(result.message);return;}
      intent.reset();
      if (retraction) {setTarget(undefined);setReason("");}
      else {setText("");setInclude(false);}
      query.reload();
      toast.success(retraction ? "یادداشت مالی پس گرفته شد" : "یادداشت مالی ثبت شد");
    } finally {setBusy(false);}
  }

  const reportExport = useFullReportExport<{items:Note[]}>(search.exportPath,{
    headings:["عملیات مرتبط","شناسهٔ عملیات","یادداشت","نویسنده","تاریخ"],
    output:data=>data.items.map(row=>[labels[row.source_kind],row.source_id??invoiceId,row.body??"",row.author_name,
      formatJalaliDateTime(row.created_at_utc)]),
    filename:"invoice-notes.csv",section:"یادداشت‌های مجاز",title:"گزارش یادداشت‌های مالی",unit:"",
  });

  return <section className="space-y-3 border-t border-[var(--ds-border)] pt-3" data-testid="invoice-notes">
    <Button size="sm" variant="subtle" icon="edit" aria-expanded={open} onClick={()=>setOpen(!open)}
      data-testid="invoice-notes-toggle">یادداشت مالی</Button>
    {open ? <>
      <Button size="sm" variant="ghost" aria-pressed={report} disabled={busy} onClick={()=>{setReport(!report);search.setOffset(0);setError("");}}>
        {report ? "همهٔ یادداشت‌های مالی" : "یادداشت‌های مالی قابل گزارش"}
      </Button>
      <NoteSearch search={search} disabled={busy || reportExport.busy} />
      {query.loading || query.refreshing ? <p role="status" className="ds-hint">در حال دریافت یادداشت‌ها…</p> : null}
      {query.error || error || reportExport.error ? <Alert>{query.error?.message ?? (error || reportExport.error)}</Alert> : null}
      {ready && !rows.length ? <p className="ds-hint">{search.term ? "یادداشت منطبقی پیدا نشد." : "یادداشت مالی ثبت نشده است."}</p> : null}
      {rows.length ? <ul className="divide-y divide-[var(--ds-border)]" data-testid="invoice-note-list">
        {rows.map(row=><li key={row.id} className="space-y-2 py-2 text-sm">
          <p className="ds-hint">{labels[row.source_kind]}{row.source_id ? ` · ${row.source_id.slice(0,8)}` : ""}
            {" · "}{row.author_name} · {formatJalaliDateTime(row.created_at_utc)}</p>
          {row.body ? <p className="whitespace-pre-wrap break-words">{row.body}</p> : null}
          {row.retracted_at_utc ? <p className="ds-hint">پس‌گرفته‌شده · {formatJalaliDateTime(row.retracted_at_utc)}
            {row.retraction_reason ? ` · ${row.retraction_reason}` : ""}</p> : null}
          {!report && query.data?.can_write && !row.retracted_at_utc && target!==row.id ?
            <Button size="sm" variant="ghost" disabled={busy} onClick={()=>{setTarget(row.id);setReason("");}}>پس‌گرفتن</Button> : null}
          {target===row.id && !report ? <form className="flex flex-wrap items-end gap-2"
            onSubmit={event=>{event.preventDefault();void save(row.id);}}>
            <label className="text-sm">دلیل پس‌گرفتن<input className="ds-input mt-1" maxLength={200} disabled={busy}
              value={reason} onChange={event=>setReason(event.target.value)} /></label>
            <Button variant="danger" type="submit" disabled={!reason.trim()||busy} loading={busy}>تأیید پس‌گرفتن</Button>
            <Button variant="cancel" disabled={busy} onClick={()=>setTarget(undefined)}>انصراف</Button>
          </form> : null}
        </li>)}
      </ul> : null}
      <NotePages search={search} hasMore={query.data?.has_more} disabled={!ready || reportExport.busy} />
      {report && rows.length ? <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="subtle" disabled={reportExport.busy} onClick={()=>void reportExport.run(false)}>CSV یادداشت‌های مالی</Button>
        <Button size="sm" variant="subtle" disabled={reportExport.busy} onClick={()=>void reportExport.run(true)}>چاپ یادداشت‌های مالی</Button>
      </div> : null}
      {!report && ready && query.data?.can_write ? <form className="grid gap-3"
        onSubmit={event=>{event.preventDefault();void save();}}>
        <SelectMenu label="عملیات مرتبط" value={selection} onChange={setSelection} disabled={busy} searchable testId="invoice-note-source"
          options={[{value:"terms",label:labels.TERMS},...query.data.sources.map(item=>({
            value:item.id,label:`${labels[item.kind]} · ${formatJalaliDateTime(item.occurred_at_utc)} · ${item.id.slice(0,8)}`,
          }))]} />
        <label className="text-sm">متن یادداشت مالی<textarea className="ds-input mt-1 min-h-20" maxLength={2000}
          value={text} onChange={event=>setText(event.target.value)} disabled={busy} data-testid="invoice-note-body" /></label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={include}
          onChange={event=>setInclude(event.target.checked)} disabled={busy} /> نمایش در گزارش مجاز مالی</label>
        <Button type="submit" className="justify-self-start" loading={busy} disabled={busy||!text.trim()}
          data-testid="invoice-note-save">ثبت یادداشت مالی</Button>
      </form> : null}
    </> : null}
  </section>;
}
