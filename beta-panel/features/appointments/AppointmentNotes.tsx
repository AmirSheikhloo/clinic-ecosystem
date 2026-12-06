"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { useSession } from "@/components/session/SessionProvider";
import { rememberWorkspace } from "@/lib/workspace-return";
import { useToast } from "@/components/feedback/Toast";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Collapsible } from "@/components/ui/Collapsible";
import { AppointmentNoteMarker } from "./AppointmentNoteMarker";
import { Icon } from "@/components/ui/Icon";
import { Popover } from "@/components/ui/Popover";
import { Button } from "@/components/ui/Button";
import { apiJson } from "@/lib/api";
import { formatJalaliDateTime } from "@/lib/format/jalali";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { useFullReportExport } from "@/features/finance/use-full-report-export";
import { NotePages, NoteSearch, useNoteSearch } from "./NoteSearch";

const kinds = [
  {value:"GENERAL",label:"توضیح نوبت"},
  {value:"DELAY",label:"تأخیر"},
  {value:"REQUEST",label:"درخواست بیمار"},
  {value:"FOLLOW_UP",label:"مراجعهٔ بعدی"},
];
type Note = {id:string;note_kind:string;body:string|null;author_name:string;created_at_utc:string;
  show_in_report:boolean;retracted_at_utc:string|null;retraction_reason:string|null;can_retract:boolean};
const kindLabel = (kind: string) => kinds.find(option=>option.value===kind)?.label ?? "یادداشت";

export function AppointmentNotes({ appointmentId, onChanged, onDraftChange, full = false, hasActiveNotes }: {
  appointmentId: string; onChanged: () => void; onDraftChange?: (dirty: boolean) => void;
  full?: boolean; hasActiveNotes?: boolean;
}) {
  const { me } = useSession();
  const [open,setOpen] = useState(full);
  const [searchOpen, setSearchOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const searchId = useId();
  const editorId = useId();
  const searchButton = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const noteInput = useRef<HTMLTextAreaElement>(null);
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
  const search = useNoteSearch(url,report,full ? 25 : 5);
  const query = useApiQuery<{items:Note[];can_add:boolean;has_more:boolean}>(open ? search.path : null,
    "بارگذاری یادداشت‌های نوبت ناموفق بود");
  const ready = query.data && !query.loading && !query.refreshing && !query.error;
  const rows = ready ? query.data?.items ?? [] : [];
  const canAdd = query.data?.can_add === true;

  useEffect(() => {
    if (open && searchOpen) searchInput.current?.focus({ preventScroll: true });
  }, [open, searchOpen]);
  useEffect(() => {
    if (open && creating && !report) noteInput.current?.focus({ preventScroll: true });
  }, [open, creating, report]);
  useEffect(() => { onDraftChange?.(Boolean(body.trim())); }, [body, onDraftChange]);

  function setReportMode(next: boolean) {
    setReport(next);
    search.setOffset(0);
    setError("");
  }
  function closeSearch() {
    setSearchOpen(false);
    search.clear();
    searchButton.current?.focus();
  }
  function cancelEditor() {
    setBody("");
    setInclude(false);
    setKind("GENERAL");
    setError("");
    setCreating(false);
  }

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
      else {cancelEditor();}
      toast.success(target ? "یادداشت پس گرفته شد" : "یادداشت نوبت ثبت شد");
      query.reload();
      onChanged();
    } finally {setBusy(false);}
  }

  const reportExport = useFullReportExport<{items:Note[]}>(full ? search.exportPath : "",{
    headings:["نوع یادداشت","متن","نویسنده","تاریخ ثبت"],
    output:data=>data.items.map(row=>[kindLabel(row.note_kind),row.body ?? "",row.author_name,formatJalaliDateTime(row.created_at_utc)]),
    filename:"appointment-notes.csv",section:"یادداشت‌های مجاز",title:"گزارش یادداشت‌های نوبت",unit:"",
  });

  return <section className="space-y-3 border-t border-[var(--ds-border)] pt-3" data-testid="appointment-notes">
    <div className="flex flex-wrap items-center justify-between gap-2">
      {full ? <h2 className="ds-section-title">همهٔ یادداشت‌های نوبت</h2> : <h3 className="flex items-center gap-2">
        <Button size="sm" variant="subtle" icon="list" aria-expanded={open} data-testid="appointment-notes-toggle"
          onClick={() => { if (open && searchOpen) closeSearch(); setOpen(!open); }}>
          یادداشت‌های نوبت
        </Button>
        {hasActiveNotes ? <span data-testid="appointment-drawer-note-marker"><AppointmentNoteMarker /></span> : null}
      </h3>}
      {open ? <Button ref={searchButton} size="sm" variant="ghost" icon="search"
        aria-label="جست‌وجوی یادداشت‌ها" aria-expanded={searchOpen} aria-controls={searchId}
        onClick={() => { if (searchOpen) closeSearch(); else setSearchOpen(true); }} /> : null}
    </div>
    {open ? <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1" role="group" aria-label="نوع نمایش یادداشت‌ها">
          <Button size="sm" variant={!report ? "subtle" : "ghost"} aria-pressed={!report}
            disabled={busy} onClick={() => setReportMode(false)}>همه یادداشت‌ها</Button>
          <Button size="sm" variant={report ? "subtle" : "ghost"} aria-pressed={report}
            disabled={busy} onClick={() => setReportMode(true)}>قابل درج در گزارش</Button>
        </div>
        {!report && canAdd ? <Button size="sm" variant="navigation" icon="plus" aria-expanded={creating}
          aria-controls={editorId} data-testid="appointment-note-add"
          disabled={busy} onClick={() => setCreating(!creating)}>افزودن یادداشت</Button> : null}
      </div>
      <div onKeyDown={(event) => {
        if (searchOpen && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeSearch(); }
      }}>
        <Collapsible id={searchId} open={searchOpen} label="جست‌وجوی یادداشت‌ها">
          <NoteSearch search={search} inputRef={searchInput} disabled={busy || reportExport.busy} />
        </Collapsible>
      </div>
      {query.loading || query.refreshing ? <p className="ds-hint" role="status">در حال دریافت یادداشت‌ها…</p> : null}
      {query.error || error || reportExport.error ? <Alert>{query.error?.message ?? (error || reportExport.error)}</Alert> : null}
      {ready && !rows.length ? <p className="ds-hint">{search.term ? "یادداشت منطبقی پیدا نشد." : "یادداشتی ثبت نشده است."}</p> : null}
      {rows.length ? <ul className="divide-y divide-[var(--ds-border)]" data-testid="appointment-note-list">
        {rows.map(row=><li key={row.id} className="space-y-2 py-2 text-sm" data-testid="appointment-note-row">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
              <p className="font-medium">{kindLabel(row.note_kind)} · {row.author_name}</p>
              <p className="ds-hint">{formatJalaliDateTime(row.created_at_utc)}
                {row.show_in_report && !row.retracted_at_utc ? " · قابل درج در گزارش" : ""}</p>
            </div>
            {!report && row.can_retract && retract !== row.id
              ? <NoteActions disabled={busy} onRetract={() => { setRetract(row.id); setReason(""); }} /> : null}
          </div>
          {row.body ? <p className="whitespace-pre-wrap break-words">{row.body}</p> : null}
          {row.retracted_at_utc ? <p className="ds-hint">پس‌گرفته‌شده · {formatJalaliDateTime(row.retracted_at_utc)}
            {row.retraction_reason ? ` · ${row.retraction_reason}` : ""}</p> : null}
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
      {full ? <NotePages search={search} hasMore={query.data?.has_more} disabled={!ready || reportExport.busy} /> : null}
      {!full && !body.trim() ? <Link href={`/appointments/notes/${appointmentId}`} className="ds-btn ds-btn-ghost ds-btn-sm"
        data-testid="appointment-note-history-link"
        onClick={(event) => {
          if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
            rememberWorkspace(me?.account_id, `/appointments/notes/${appointmentId}`, appointmentId);
          }
        }}>تاریخچه و گزارش یادداشت‌ها <Icon name="chevronLeft" size="sm" /></Link> : null}
      {full && report && rows.length ? <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="subtle" disabled={reportExport.busy} onClick={()=>void reportExport.run(false)}>CSV یادداشت‌ها</Button>
        <Button size="sm" variant="subtle" disabled={reportExport.busy} onClick={()=>void reportExport.run(true)}>چاپ یادداشت‌ها</Button>
      </div> : null}
      {!report ? <Collapsible id={editorId} open={creating} label="افزودن یادداشت">
        <form className="grid gap-3 pt-2" onSubmit={event=>{event.preventDefault();void save();}}>
          <SelectMenu label="نوع یادداشت نوبت" value={kind} onChange={setKind} options={kinds} disabled={busy} />
          <label className="text-sm">متن یادداشت<textarea ref={noteInput} className="ds-input mt-1 min-h-20" maxLength={2000}
            value={body} onChange={event=>setBody(event.target.value)} disabled={busy} data-testid="appointment-note-body" /></label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={include}
            onChange={event=>setInclude(event.target.checked)} disabled={busy} /> نمایش در گزارش مجاز نوبت</label>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" loading={busy} disabled={!body.trim() || busy || !canAdd}
              data-testid="appointment-note-save">ثبت یادداشت نوبت</Button>
            <Button variant="cancel" disabled={busy} onClick={cancelEditor}>انصراف از یادداشت</Button>
          </div>
        </form>
      </Collapsible> : null}
    </> : null}
  </section>;
}


function NoteActions({ disabled, onRetract }: { disabled: boolean; onRetract: () => void }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <div ref={anchor}>
      <Button ref={button} size="sm" variant="ghost" icon="more" aria-label="عملیات یادداشت" aria-haspopup="menu"
        aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)} />
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={anchor} returnFocusRef={button} label="عملیات یادداشت" role="menu">
        <button type="button" role="menuitem" className="ds-btn ds-btn-ghost ds-btn-sm !text-red-700"
          data-testid="appointment-note-retract" onClick={() => { setOpen(false); onRetract(); }}>
          <Icon name="trash" size="sm" /> پس‌گرفتن یادداشت
        </button>
      </Popover>
    </div>
  );
}
