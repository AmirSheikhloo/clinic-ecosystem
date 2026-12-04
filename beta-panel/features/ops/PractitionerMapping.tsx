"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { apiJson } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";

type Option = {id:string;label:string};

export function PractitionerMapping({onMapped}: {onMapped:()=>void}) {
  const [open,setOpen] = useState(false);
  const [staffId,setStaffId] = useState("");
  const [resourceId,setResourceId] = useState("");
  const [refresh,setRefresh] = useState(0);
  const [busy,setBusy] = useState(false);
  const [feedback,setFeedback] = useState<{message:string;ok:boolean}|null>(null);
  const options = useApiQuery<{staff:Option[];resources:Option[]}>(open ? "/api/v1/ops/practitioner-mapping-options" : null,
    "بارگذاری منابع و درمانگران ناموفق بود",refresh);
  async function connect() {
    setBusy(true);
    setFeedback(null);
    try {
      const result = await apiJson("/api/v1/ops/practitioner-mappings", {method:"POST",
        body:{staff_profile_id:staffId,resource_id:resourceId},fallbackMessage:"اتصال منبع درمانگر ناموفق بود"});
      setFeedback({message:result.ok ? "منبع به پروفایل درمانگر متصل شد" : result.message,ok:result.ok});
      if (result.ok) { setStaffId(""); setResourceId(""); setRefresh(value=>value+1); onMapped(); }
    } finally { setBusy(false); }
  }
  return <section className="space-y-3" data-testid="practitioner-mapping">
    <Button size="sm" variant="subtle" aria-expanded={open} onClick={()=>setOpen(!open)}>اتصال پروفایل درمانگر به منبع</Button>
    {open ? <form className="ds-card grid items-end gap-3 p-4 md:grid-cols-[1fr_1fr_auto]" onSubmit={event=>{
      event.preventDefault(); if (staffId && resourceId && !busy) void connect();
    }}>
      {options.loading ? <p className="ds-hint md:col-span-3" role="status">در حال دریافت درمانگران و منابع…</p> : null}
      {options.error ? <div className="md:col-span-3"><Alert>{options.error.message}</Alert></div> : null}
      {options.data && (!options.data.staff.length || !options.data.resources.length) ?
        <p className="ds-hint md:col-span-3">برای اتصال، یک پروفایل فعال درمانگر و یک منبع درمانگر آزاد لازم است.</p> : null}
      <SelectMenu label="پروفایل درمانگر" value={staffId} onChange={setStaffId} searchable disabled={busy}
        options={(options.data?.staff ?? []).map(item=>({value:item.id,label:item.label}))}/>
      <SelectMenu label="منبع درمانگر" value={resourceId} onChange={setResourceId} searchable disabled={busy}
        options={(options.data?.resources ?? []).map(item=>({value:item.id,label:item.label}))}/>
      <Button type="submit" disabled={busy || !staffId || !resourceId}>اتصال</Button>
      {feedback ? <div className="md:col-span-3"><Alert tone={feedback.ok ? "ok" : "danger"}>{feedback.message}</Alert></div> : null}
    </form> : null}
  </section>;
}
