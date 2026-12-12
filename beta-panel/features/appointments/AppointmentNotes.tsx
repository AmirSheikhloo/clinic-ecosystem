"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { useSession } from "@/components/session/SessionProvider";
import { rememberWorkspace } from "@/lib/workspace-return";
import { useToast } from "@/components/feedback/Toast";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Collapsible } from "@/components/ui/Collapsible";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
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
const noteModes = [
  { value: "all", label: "همه یادداشت‌ها" },
  { value: "report", label: "قابل درج در گزارش" },
] as const;
type Note = {id:string;note_kind:string;body:string|null;author_name:string;created_at_utc:string;
  show_in_report:boolean;retracted_at_utc:string|null;retraction_reason:string|null;can_retract:boolean;
  version:number; edited_at_utc?:string; editor_name?:string; can_edit?:boolean; can_review_versions?:boolean;};
type EditDraft = { id: string; version: number; original: string; content: string; reason: string };
type NoteRevision = { version: number; body: string; reason: string | null; actor_name: string; recorded_at_utc: string };
const kindLabel = (kind: string) => kinds.find(option=>option.value===kind)?.label ?? "یادداشت";

function afterExpansion(element: HTMLElement, ready: () => void) {
  let canceled = false;
  const frame = requestAnimationFrame(() => {
    const animations: Animation[] = [];
    for (let region = element.closest(".ds-collapsible"); region; region = region.parentElement?.closest(".ds-collapsible") ?? null) {
      animations.push(...region.getAnimations());
    }
    void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
      if (!canceled) ready();
    });
  });
  return () => { canceled = true; cancelAnimationFrame(frame); };
}

export function AppointmentNotes({ appointmentId, onChanged, onDraftChange, full = false, hasActiveNotes, initialOpen }: {
  appointmentId: string; onChanged: () => void; onDraftChange?: (dirty: boolean) => void;
  full?: boolean; hasActiveNotes?: boolean; initialOpen?: boolean;
}) {
  const { me } = useSession();
  const [open,setOpen] = useState(full || initialOpen === true);
  const [activated, setActivated] = useState(open);
  const [searchOpen, setSearchOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const searchId = useId();
  const editorId = useId();
  const notesId = useId();
  const searchButton = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const noteInput = useRef<HTMLTextAreaElement>(null);
  const editorForm = useRef<HTMLFormElement>(null);
  const focusNewEditor = useRef(false);
  const editInput = useRef<HTMLTextAreaElement>(null);
  const [report,setReport] = useState(false);
  const [kind,setKind] = useState("GENERAL");
  const [body,setBody] = useState("");
  const [include,setInclude] = useState(false);
  const [retract,setRetract] = useState<string>();
  const [edit, setEdit] = useState<EditDraft>();
  const [versions, setVersions] = useState<{ note: string; offset: number }>();
  const [reason,setReason] = useState("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const toast = useToast();
  const intent = useIdempotencyKey();
  const url = `/api/v1/appointments/${appointmentId}/operational-notes`;
  const search = useNoteSearch(url,report,full ? 25 : 5);
  const query = useApiQuery<{items:Note[];can_add:boolean;has_more:boolean}>(activated ? search.path : null,
    "بارگذاری یادداشت‌های نوبت ناموفق بود");
  const history = useApiQuery<{ items: Note[] }>(activated && !full ? `${url}?limit=1` : null,
    "بررسی وجود تاریخچهٔ یادداشت‌ها ناموفق بود");
  const hasHistory = !history.error && (history.data?.items.length ?? 0) > 0;
  const revisions = useApiQuery<{items: NoteRevision[]; has_more: boolean}>(
    versions && open ? `${url}/${versions.note}/revisions?offset=${versions.offset}` : null,
    "بارگذاری نسخه‌های یادداشت ناموفق بود",
  );
  const ready = query.data && !query.loading && !query.refreshing && !query.error;
  const rows = ready ? query.data?.items ?? [] : [];
  const canAdd = query.data?.can_add === true;

  useEffect(() => {
    const input = searchInput.current;
    if (open && searchOpen && input) return afterExpansion(input, () => input.focus({ preventScroll: true }));
  }, [open, searchOpen]);
  useEffect(() => {
    const form = editorForm.current;
    if (!open || !creating || report || !focusNewEditor.current || !form) return;
    return afterExpansion(form, () => {
      focusNewEditor.current = false;
      const reduced = document.documentElement.dataset.motion === "reduced" ||
        matchMedia("(prefers-reduced-motion: reduce)").matches;
      const behavior = reduced ? "instant" : "smooth";
      const drawer = form.closest<HTMLElement>(".ds-drawer .ds-dialog-body");
      if (drawer) {
        const bounds = drawer.getBoundingClientRect();
        const scale = bounds.height / (drawer.offsetHeight || 1);
        drawer.scrollTo({ top: drawer.scrollTop + (form.getBoundingClientRect().top - bounds.top) / scale - 8, behavior });
      } else {
        form.scrollIntoView({ block: "nearest", behavior });
      }
      noteInput.current?.focus({ preventScroll: true });
    });
  }, [open, creating, report]);
  const dirty = Boolean(body.trim() || reason.trim() || (edit && (edit.content !== edit.original || edit.reason.trim())));
  const editingId = edit?.id;
  useEffect(() => { onDraftChange?.(dirty); }, [dirty, onDraftChange]);
  useEffect(() => {
    if (editingId) editInput.current?.focus({ preventScroll: true });
  }, [editingId]);

  function setReportMode(next: boolean) {
    setReport(next);
    setVersions(undefined);
    search.setOffset(0);
    setError("");
  }
  function closeSearch() {
    setSearchOpen(false);
    search.clear();
    searchButton.current?.focus();
  }
  function cancelEditor() {
    focusNewEditor.current = false;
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
      const feedback = toast.capture();
      const result = await apiJson(target ? url+"/"+target+"/retract" : url, {
        method:"POST",body:payload,idempotencyKey:intent.keyFor({target,payload}),fallbackMessage:"ثبت تغییر یادداشت ناموفق بود",
      });
      if (!result.ok) {feedback.failureAfterClose(result.status === 0 || result.status >= 500);setError(result.message);return;}
      intent.reset();
      if (target) {setReason("");setRetract(undefined);}
      else {cancelEditor();}
      feedback.success(target ? "یادداشت پس گرفته شد" : "یادداشت نوبت ثبت شد");
      query.reload();
      history.reload();
      onChanged();
    } finally {setBusy(false);}
  }

  async function saveRevision(draft: EditDraft) {
    const payload = { body: draft.content.trim(), reason: draft.reason.trim(), expected_version: draft.version };
    if (busy || !payload.body || !payload.reason || payload.body === draft.original) return;
    setBusy(true);
    setError("");
    try {
      const feedback = toast.capture();
      const result = await apiJson(`${url}/${draft.id}/revisions`, {
        method: "POST", body: payload, idempotencyKey: intent.keyFor({ target: draft.id, payload }),
        fallbackMessage: "ثبت نسخهٔ جدید یادداشت ناموفق بود",
      });
      if (!result.ok) {
        feedback.failureAfterClose(result.status === 0 || result.status >= 500);
        setError(result.status === 409 ? "یادداشت تغییر کرده است. نسخهٔ تازه را بررسی و دوباره ویرایش کنید." : result.message);
        if (result.status === 409) query.reload();
        return;
      }
      intent.reset();
      setEdit(undefined);
      feedback.success("نسخهٔ جدید یادداشت ثبت شد");
      query.reload();
      history.reload();
      if (versions?.note === draft.id) revisions.reload();
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  const reportExport = useFullReportExport<{items:Note[]}>(full ? search.exportPath : "",{
    headings:["نوع یادداشت","متن","نویسنده","تاریخ ثبت"],
    output:data=>data.items.map(row=>[kindLabel(row.note_kind),row.body ?? "",row.author_name,formatJalaliDateTime(row.created_at_utc)]),
    filename:"appointment-notes.csv",section:"یادداشت‌های مجاز",title:"گزارش یادداشت‌های نوبت",unit:"",
  });

  return <section className={`space-y-3${full ? "" : " border-t border-[var(--ds-border)] pt-3"}`} data-testid="appointment-notes">
    <div className="flex flex-wrap items-center justify-between gap-2" data-testid="appointment-notes-toolbar">
      {full ? <h2 className="ds-section-title">همهٔ یادداشت‌های نوبت</h2> : <h3 className="flex items-center gap-2">
        <Button size="sm" variant="subtle" aria-expanded={open} aria-controls={notesId}
          data-testid="appointment-notes-toggle" disabled={dirty || busy}
          onClick={() => {
            if (open && searchOpen) { setSearchOpen(false); search.clear(); }
            if (!open) setActivated(true);
            setOpen(!open);
          }}>
          {hasActiveNotes ? <span data-testid="appointment-drawer-note-marker"><AppointmentNoteMarker /></span> : <Icon name="note" size="sm" />}
          یادداشت‌های نوبت
          <span className={`transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}><Icon name="chevronDown" size="sm" /></span>
        </Button>
      </h3>}
      {open ? <div className="flex items-center gap-2">
        {!report && canAdd ? <Button size="sm" variant="navigation" icon="plus" aria-expanded={creating}
          aria-controls={editorId} data-testid="appointment-note-add"
          disabled={busy || !!edit || !!retract} onClick={() => {
            focusNewEditor.current = !creating;
            setCreating(!creating);
          }}>افزودن یادداشت</Button> : null}
        <Button ref={searchButton} size="sm" variant="ghost" icon="search"
          aria-label="جست‌وجوی یادداشت‌ها" aria-expanded={searchOpen} aria-controls={searchId}
          disabled={Boolean(edit || retract)} onClick={() => { if (searchOpen) closeSearch(); else setSearchOpen(true); }} />
      </div> : null}
    </div>
    <Collapsible id={notesId} open={open} label="یادداشت‌های نوبت" testId="appointment-notes-content">
      <div className="space-y-3">
      <SegmentedControl label="نوع نمایش یادداشت‌ها" options={noteModes} value={report ? "report" : "all"}
        disabled={busy || dirty || !!edit || !!retract} onChange={mode => setReportMode(mode === "report")} />
      <div onKeyDown={(event) => {
        if (searchOpen && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeSearch(); }
      }}>
        <Collapsible id={searchId} open={searchOpen} label="جست‌وجوی یادداشت‌ها">
          <NoteSearch search={search} inputRef={searchInput} disabled={busy || reportExport.busy || !!edit || !!retract} />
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
              {row.edited_at_utc ? <p className="ds-hint">ویرایش‌شده · {row.editor_name} · {formatJalaliDateTime(row.edited_at_utc)}</p> : null}
            </div>
            {!report && (row.can_retract || row.can_edit) && edit?.id !== row.id && retract !== row.id
              ? <NoteActions disabled={busy || dirty || !!edit || !!retract}
                onRetract={row.can_retract ? () => { setRetract(row.id); setReason(""); } : undefined}
                onEdit={row.can_edit && row.body ? () => {
                  setEdit({ id: row.id, version: row.version, original: row.body!, content: row.body!, reason: "" });
                  setCreating(false);
                  setError("");
                } : undefined} /> : null}
          </div>
          {row.body ? <p className="whitespace-pre-wrap break-words">{row.body}</p> : null}
          {row.retracted_at_utc ? <p className="ds-hint">پس‌گرفته‌شده · {formatJalaliDateTime(row.retracted_at_utc)}
            {row.retraction_reason ? ` · ${row.retraction_reason}` : ""}</p> : null}
          {!report && edit?.id === row.id ? <form className="space-y-2"
            onSubmit={event => { event.preventDefault(); void saveRevision(edit); }}>
            <label className="block text-sm">متن جدید یادداشت<textarea ref={editInput} className="ds-input mt-1 min-h-20"
              value={edit.content} maxLength={2000} onChange={event => setEdit({ ...edit, content: event.target.value })}
              data-testid="appointment-note-edit-body" disabled={busy} /></label>
            <label className="block text-sm">دلیل ویرایش<input className="ds-input mt-1" value={edit.reason}
              maxLength={200} onChange={event => setEdit({ ...edit, reason: event.target.value })}
              data-testid="appointment-note-edit-reason" disabled={busy} /></label>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" loading={busy} disabled={busy || !edit.content.trim() ||
                edit.content.trim() === edit.original || !edit.reason.trim() || edit.version !== row.version}>ثبت نسخهٔ جدید</Button>
              <Button variant="cancel" disabled={busy} onClick={() => { setEdit(undefined); setError(""); }}>انصراف از ویرایش</Button>
            </div>
          </form> : null}
          {full && !report && row.can_review_versions ? <>
            <Button variant="ghost" size="sm" aria-expanded={versions?.note === row.id}
              onClick={() => setVersions(versions?.note === row.id ? undefined : { note: row.id, offset: 0 })}>نسخه‌های یادداشت</Button>
            {versions?.note === row.id ? <section className="space-y-2 border-s border-[var(--ds-border)] ps-3"
              aria-label="نسخه‌های یادداشت">
              {revisions.loading || revisions.refreshing ? <p role="status" className="ds-hint">در حال دریافت نسخه‌ها…</p> : null}
              {revisions.error ? <Alert>{revisions.error.message}</Alert> : null}
              {!revisions.loading && !revisions.refreshing && !revisions.error ? <ol className="space-y-2">
                {revisions.data?.items.map(revision => <li key={revision.version}>
                  <p className="ds-hint">{revision.version ? `نسخهٔ ${revision.version}` : "نسخهٔ اصلی"} · {revision.actor_name}
                    {" · "}{formatJalaliDateTime(revision.recorded_at_utc)}</p>
                  <p className="whitespace-pre-wrap break-words">{revision.body}</p>
                  {revision.reason ? <p className="ds-hint">{revision.reason}</p> : null}
                </li>)}
              </ol> : null}
              {versions.offset || revisions.data?.has_more ? <div className="flex gap-2">
                <Button size="sm" variant="subtle" disabled={!versions.offset || revisions.refreshing}
                  onClick={() => setVersions({ note: row.id, offset: versions.offset - 25 })}>قبلی</Button>
                <Button size="sm" variant="subtle" disabled={!revisions.data?.has_more || revisions.refreshing}
                  onClick={() => setVersions({ note: row.id, offset: versions.offset + 25 })}>بعدی</Button>
              </div> : null}
            </section> : null}
          </> : null}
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
      {full ? <NotePages search={search} hasMore={query.data?.has_more} disabled={!ready || reportExport.busy || !!edit || !!retract || dirty} /> : null}
      {!full ? <Collapsible open={hasHistory && !dirty && !edit && !retract} label="دسترسی به تاریخچهٔ یادداشت‌ها">
        {hasHistory ? <Link href={`/appointments/notes/${appointmentId}`} className="ds-btn ds-btn-ghost ds-btn-sm"
        data-testid="appointment-note-history-link"
        onClick={(event) => {
          if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
            rememberWorkspace(me?.account_id, `/appointments/notes/${appointmentId}`, appointmentId,
              { kind: "appointment", notes: true }, event.currentTarget);
          }
        }}>تاریخچه و گزارش یادداشت‌ها <Icon name="chevronLeft" size="sm" /></Link> : null}
      </Collapsible> : null}
      {full && report && rows.length ? <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="subtle" disabled={reportExport.busy} onClick={()=>void reportExport.run(false)}>CSV یادداشت‌ها</Button>
        <Button size="sm" variant="subtle" disabled={reportExport.busy} onClick={()=>void reportExport.run(true)}>چاپ یادداشت‌ها</Button>
      </div> : null}
      {!report ? <Collapsible id={editorId} open={creating} label="افزودن یادداشت">
        <form ref={editorForm} className="grid gap-3 pt-2" onSubmit={event=>{event.preventDefault();void save();}}>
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
      </div>
    </Collapsible>
  </section>;
}


function NoteActions({ disabled, onEdit, onRetract }: { disabled: boolean; onEdit?: () => void; onRetract?: () => void }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  function choose(action: () => void) {
    setOpen(false);
    action();
  }
  return (
    <div ref={anchor}>
      <Button ref={button} size="sm" variant="ghost" icon="more" aria-label="عملیات یادداشت" aria-haspopup="menu"
        aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)} />
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={anchor} returnFocusRef={button} label="عملیات یادداشت" role="menu">
        {onEdit ? <button type="button" role="menuitem" className="ds-ops-menu-item"
          data-testid="appointment-note-edit" onClick={() => choose(onEdit)}>
          <Icon name="edit" size="sm" /> ویرایش یادداشت
        </button> : null}
        {onRetract ? <button type="button" role="menuitem" className="ds-ops-menu-item text-[var(--ds-danger)]"
          data-testid="appointment-note-retract" onClick={() => choose(onRetract)}>
          <Icon name="trash" size="sm" /> پس‌گرفتن یادداشت
        </button> : null}
      </Popover>
    </div>
  );
}
