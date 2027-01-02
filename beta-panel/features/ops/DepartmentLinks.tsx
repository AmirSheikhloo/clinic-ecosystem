"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { SelectMenu, type SelectOption } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { apiJson } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";

type LinkKind = "service" | "practitioner";
type Link = {kind:LinkKind;target_id:string;label:string;is_active:boolean};

export function DepartmentLinks({id, name, services, practitioners}: {
  id:string; name:string; services:SelectOption[]; practitioners:SelectOption[];
}) {
  const endpoint = `/api/v1/ops/departments/${id}/links`;
  const [kind, setKind] = useState<LinkKind>("service");
  const [target, setTarget] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{message:string;ok:boolean}|null>(null);
  const list = useApiQuery<{items:Link[]}>(endpoint, "بارگذاری پیوندهای بخش ناموفق بود", refresh);
  const targets = kind === "service" ? services : practitioners;

  async function save(kind:LinkKind, target_id:string, is_active:boolean) {
    setBusy(true);
    setFeedback(null);
    try {
      const result = await apiJson(endpoint, {method:"PUT", body:{kind,target_id,is_active}, fallbackMessage:"ذخیرهٔ پیوند ناموفق بود"});
      setFeedback({message:result.ok ? "پیوند ذخیره شد" : result.message, ok:result.ok});
      if (result.ok) setRefresh(value=>value+1);
    } finally { setBusy(false); }
  }

  return <section className="space-y-3 border-t border-[var(--ds-border)] pt-3" data-testid="department-links">
    <h3 className="font-medium">خدمات و درمانگران {name}</h3>
    <form className="grid items-end gap-3 md:grid-cols-[1fr_2fr_auto]" onSubmit={event=>{event.preventDefault();if(target) void save(kind,target,true);}}>
      <SelectMenu label="نوع پیوند" value={kind} onChange={value=>{setKind(value as LinkKind);setTarget("");}}
        options={[{value:"service",label:"خدمت"},{value:"practitioner",label:"درمانگر"}]} disabled={busy}/>
      <SelectMenu label={kind === "service" ? "انتخاب خدمت" : "انتخاب درمانگر"} value={target}
        options={targets} onChange={setTarget} searchable disabled={busy} testId="department-link-target"/>
      <Button type="submit" disabled={busy || !target}>ثبت پیوند</Button>
    </form>
    {feedback ? <Alert tone={feedback.ok ? "ok" : "danger"}>{feedback.message}</Alert> : null}
    {list.error ? <Alert>{list.error.message}</Alert> : null}
    {list.loading ? <p role="status" className="ds-hint">در حال دریافت پیوندها…</p> : null}
    {list.data?.items.length === 0 ? <p className="ds-hint">پیوندی برای این بخش ثبت نشده است.</p> : null}
    <ul className="divide-y divide-[var(--ds-border)]">
      {list.data?.items.map(link=><li key={link.kind+link.target_id} className="flex flex-wrap items-center justify-between gap-2 py-2">
        <span>{link.label} · {link.kind === "service" ? "خدمت" : "درمانگر"} · {link.is_active ? "فعال" : "غیرفعال"}</span>
        <Button size="sm" variant={link.is_active ? "danger" : "subtle"} disabled={busy}
          onClick={()=>void save(link.kind,link.target_id,!link.is_active)}>{link.is_active ? "غیرفعال کردن" : "فعال کردن"}</Button>
      </li>)}
    </ul>
  </section>;
}
