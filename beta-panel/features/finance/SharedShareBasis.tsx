"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { apiJson } from "@/lib/api";
import { normalizeInputDigits } from "@/lib/format/digits";
import { formatToman } from "@/lib/format/money";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";

type Line={id:string;description:string};
type Member={staff_profile_id:string;staff_name:string;weight:string;gross_basis_irr:string;payable_basis_irr:string;contractual_irr:string};
type Candidate={staff_profile_id:string;staff_name:string;rule_id:string;recorded_rule_id?:string;recorded_policy?:string};
type Basis={items:Member[];options:Candidate[];invoice_version:number};
type Preview={items:Member[];clinic_limit_irr:string};

export function SharedShareBasis({invoiceId,lines,onSaved}:{invoiceId:string;lines:Line[];onSaved:()=>void}) {
  const [open,setOpen]=useState(false);
  const [line,setLine]=useState(lines[0]?.id??"");
  if(!lines.length)return null;
  return <details className="space-y-3 border-t border-[var(--ds-border)] pt-3" data-testid="shared-share-basis"
    onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">مبنای سهم خدمت مشترک</summary>
    {open&&lines.length>1?<SelectMenu label="ردیف خدمت" value={line}
      options={lines.map(item=>({value:item.id,label:item.description}))} onChange={setLine}/>:null}
    {open&&line?<BasisEditor key={line} path={`/api/v1/finance/invoices/${invoiceId}/lines/${line}/shared-basis`} onSaved={onSaved}/>:null}
  </details>;
}

function BasisEditor({path,onSaved}:{path:string;onSaved:()=>void}) {
  const basis=useApiQuery<Basis>(path,"دریافت مبنای سهم ناموفق بود");
  const [weights,setWeights]=useState<Record<string,string>>({});
  const [reason,setReason]=useState("");
  const [preview,setPreview]=useState<Preview|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const idem=useIdempotencyKey();
  if(basis.error)return <Alert>{basis.error.message}</Alert>;
  if(!basis.data||basis.loading)return <p role="status" className="ds-hint">در حال دریافت مبنای سهم…</p>;
  if(basis.data.items.length)return <Distribution items={basis.data.items}/>;
  const options=basis.data.options;
  if(options.length<2)return <p className="ds-hint">این ردیف کمتر از دو درمانگر واجد شرایط دارد.</p>;
  const members=options.map(option=>({staff_profile_id:option.staff_profile_id,
    rule_id:option.recorded_policy&&option.recorded_policy!=="INHERIT" ? option.recorded_rule_id : option.rule_id,
    weight:Number(weights[option.staff_profile_id]||1)}));
  const valid=reason.trim().length>0&&members.every(member=>Number.isSafeInteger(member.weight)&&member.weight>0);
  async function run(save:boolean){
    if(!valid||busy||!basis.data)return;
    setBusy(true);setError("");
    const body={expected_version:basis.data.invoice_version,members,reason:reason.trim()};
    try{
      if(save){
        const result=await apiJson(path,{method:"POST",body,idempotencyKey:idem.keyFor(body),fallbackMessage:"تثبیت مبنای سهم ناموفق بود"});
        if(result.ok){idem.reset();setPreview(null);basis.reload();onSaved();}
        else setError(result.message);
      }else{
        const result=await apiJson<Preview>(path+"-preview",{method:"POST",body,fallbackMessage:"محاسبهٔ مبنای سهم ناموفق بود"});
        if(result.ok)setPreview(result.data);else setError(result.message);
      }
    }finally{setBusy(false);}
  }
  return <section className="space-y-3 text-sm" aria-label="تنظیم سهم مشترک">
    <p className="ds-hint">وزن هر درمانگر نسبت او از مبلغ خدمت است. تخفیف را پیش از تثبیت سهم ثبت کنید.</p>
    <div className="grid gap-2 sm:grid-cols-2">
      {options.map(option=><label className="block" key={option.staff_profile_id}>
        <span className="ds-field-label">{option.staff_name} · وزن مبنا</span>
        <input className="ds-input" dir="ltr" inputMode="numeric" value={weights[option.staff_profile_id]??"1"} disabled={busy}
          onChange={event=>{const next=normalizeInputDigits(event.target.value);
            if(/^\d{0,15}$/.test(next)){setWeights(current=>({...current,[option.staff_profile_id]:next}));setPreview(null);}}}/>
      </label>)}
    </div>
    <label className="block"><span className="ds-field-label">دلیل تعیین سهم مشترک</span>
      <input className="ds-input" value={reason} maxLength={500} disabled={busy}
        onChange={event=>{setReason(event.target.value);setPreview(null);}}/>
    </label>
    {preview?<><Distribution items={preview.items}/>{preview.clinic_limit_irr!=="0"?<p>سقف تعهد کلینیک {formatToman(preview.clinic_limit_irr)} تومان</p>:null}</>:null}
    {error?<Alert>{error}</Alert>:null}
    <div className="flex flex-wrap gap-2">
      <Button variant="subtle" disabled={!valid||busy} onClick={()=>void run(false)}>پیش‌نمایش سهم مشترک</Button>
      {preview?<Button disabled={!valid||busy} onClick={()=>void run(true)}>تثبیت مبنای سهم</Button>:null}
    </div>
  </section>;
}

function Distribution({items}:{items:Member[]}) {
  return <ul className="divide-y divide-[var(--ds-border)] text-sm" data-testid="shared-basis-distribution">
    {items.map(row=><li key={row.staff_profile_id} className="flex flex-wrap items-center justify-between gap-2 py-2">
      <p>{row.staff_name} · وزن <bdi>{row.weight}</bdi></p>
      <p className="tabular-nums">مبنای تعرفه {formatToman(row.gross_basis_irr)} · سهم {formatToman(row.contractual_irr)} تومان</p>
    </li>)}
  </ul>;
}
