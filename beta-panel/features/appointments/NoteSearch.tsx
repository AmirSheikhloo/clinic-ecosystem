"use client";

import { useState, type RefObject } from "react";
import { Button } from "@/components/ui/Button";
import { buildQuery } from "@/lib/api";

const LIMIT = 25;

export function useNoteSearch(url: string, reportOnly: boolean, limit = LIMIT) {
  const [draft, setDraft] = useState("");
  const [term, setTerm] = useState("");
  const [offset, setOffset] = useState(0);
  const filters = {q:term || undefined,report_only:reportOnly || undefined};
  return {
    draft, setDraft, term, offset, setOffset,
    path: url+buildQuery({...filters,limit,offset}),
    exportPath: url+buildQuery({...filters,report_only:true,export_all:true}),
    submit() {setTerm(draft.trim());setOffset(0);},
    clear() {setDraft("");setTerm("");setOffset(0);},
  };
}

export function NoteSearch({search, disabled, inputRef}: {
  search: ReturnType<typeof useNoteSearch>;
  disabled: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  return <form className="flex flex-wrap items-end gap-2" onSubmit={event=>{event.preventDefault();search.submit();}}>
    <label className="grid grow gap-1 text-sm">جست‌وجوی متن یادداشت
      <input ref={inputRef} type="search" className="ds-input" value={search.draft}
        onChange={event=>search.setDraft(event.target.value)} maxLength={120} />
    </label>
    <Button size="sm" type="submit" variant="subtle" disabled={disabled}>جست‌وجو</Button>
    {search.term ? <Button size="sm" variant="ghost" onClick={search.clear}>پاک‌کردن جست‌وجو</Button> : null}
  </form>;
}

export function NotePages({search, hasMore, disabled}: {
  search: ReturnType<typeof useNoteSearch>;
  hasMore?: boolean;
  disabled: boolean;
}) {
  if (!search.offset && !hasMore) return null;
  return <nav className="flex gap-2" aria-label="صفحه‌بندی یادداشت‌ها">
    <Button size="sm" variant="ghost" disabled={disabled || search.offset === 0}
      onClick={()=>search.setOffset(search.offset-LIMIT)}>صفحهٔ قبل</Button>
    <Button size="sm" variant="ghost" disabled={disabled || !hasMore}
      onClick={()=>search.setOffset(search.offset+LIMIT)}>صفحهٔ بعد</Button>
  </nav>;
}
