"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Alert } from "@/components/feedback/Alert";
import { useSession } from "@/components/session/SessionProvider";
import { JalaliDateField } from "@/components/forms/jalali/JalaliDateField";
import { MoneyInput } from "@/components/forms/MoneyInput";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { apiJson, buildQuery } from "@/lib/api";
import { normalizeInputDigits } from "@/lib/format/digits";
import { formatJalaliDateTime, formatJalaliFromTehranYmd } from "@/lib/format/jalali";
import { formatToman } from "@/lib/format/money";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { rememberWorkspace } from "@/lib/workspace-return";

const PATH = "/api/v1/finance/treatment-packages";
const optionsBoth = (label: string) => ({value:"",label});

type PackageRow = {
  id:string; title:string; agreement_reference:string; invoice_id:string; invoice_status:string;
  agreed_irr:number; units_count:number; cancelled:boolean;
};
type PackageDetail = PackageRow & {
  expires_on_tehran:string|null;
  used_irr:number; unused_contract_irr:number; payable_irr:number; allocated_irr:number;
  outstanding_irr:number; pending_refund_irr:number; refunded_irr:number;
  maximum_cancellation_fee_irr:number; matched_receipts_irr:number;
  units:{ordinal:number; service_name:string; value_irr:number; performed_at_utc:string|null}[];
  cancellation:null|{retained_irr:number;released_irr:number;fee_irr:number;reason:string};
};
type PurchaseOptions = {
  departments:{id:string;department_name:string}[]; allow_unassigned:boolean;
  services:{id:string;service_name:string}[]; courses:{id:string;service_id:string;service_name:string}[];
};
type Candidate = {id:string;service_name:string;occurred_at_utc:string};
type UnitInput = {id:number;service:string;count:string;weight:string};

export function TreatmentPackages({patientId,packageId,selectedInvoice,refresh,canDraft,canAdjust,canRedeem,onOpenInvoice,onChanged}:{
  patientId:string; packageId:string|null; selectedInvoice:string|null; refresh:number; canDraft:boolean; canAdjust:boolean;
  canRedeem:boolean; onOpenInvoice:(id:string)=>void; onChanged:()=>void;
}) {
  const [open,setOpen]=useState(Boolean(packageId));
  const [create,setCreate]=useState(false);
  const [selected,setSelected]=useState<string|null>(packageId);
  const packages=useApiQuery<{items:PackageRow[]}>(open ? PATH+buildQuery({patient_id:patientId}) : null,
    "بارگذاری بسته‌های درمانی ناموفق بود",refresh);
  const items=packages.data?.items??[];
  const active=items.find(item=>item.id===selected)??items.find(item=>item.invoice_id===selectedInvoice);
  return <details className="ds-card space-y-3 p-4" open={open} onToggle={event=>setOpen(event.currentTarget.open)}
    data-testid="treatment-packages">
    <summary className="cursor-pointer text-base font-semibold">بسته‌های تجاری درمان</summary>
    <p className="ds-hint">توافق خرید، مصرف جلسه‌های انجام‌شده و مانده بسته را در کنار صورتحساب بیمار بررسی کنید.</p>
    {open?<div className="space-y-4">
      {canDraft?<Button size="sm" variant={create?"ghost":"subtle"} onClick={()=>setCreate(v=>!v)}>
        {create?"بستن فرم خرید":"ثبت توافق خرید بسته"}
      </Button>:null}
      {create?<PurchaseForm patientId={patientId} onCreated={id=>{setCreate(false);setSelected(id);onChanged();}}/>:null}
      {packages.error?<Alert>{packages.error.message}</Alert>:packages.loading?<p role="status">در حال دریافت بسته‌ها…</p>:null}
      {packages.data&&!items.length?<p className="ds-hint">برای این بیمار بسته‌ای ثبت نشده است.</p>:null}
      {items.length?<SelectMenu label="بسته درمان" value={active?.id??""} onChange={setSelected}
        options={items.map(item=>({value:item.id,label:`${item.title} · ${item.cancelled?"لغوشده":item.invoice_status==="DRAFT"?"پیش‌نویس":"ثبت‌شده"}`}))}/>:null}
      {active?<PackageLedger key={active.id} packageId={active.id} refresh={refresh}
        canAdjust={canAdjust} canRedeem={canRedeem} onOpenInvoice={onOpenInvoice} onChanged={onChanged}/>:null}
    </div>:null}
  </details>;
}

function PurchaseForm({patientId,onCreated}:{patientId:string;onCreated:(id:string)=>void}) {
  const [department,setDepartment]=useState("");
  const [course,setCourse]=useState("");
  const [title,setTitle]=useState("");
  const [reference,setReference]=useState("");
  const [price,setPrice]=useState<number|"">("");
  const [fee,setFee]=useState<number|"">("");
  const [expiry,setExpiry]=useState("");
  const [units,setUnits]=useState<UnitInput[]>([{id:1,service:"",count:"1",weight:"1"}]);
  const [nextId,setNextId]=useState(2);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const idem=useIdempotencyKey();
  const options=useApiQuery<PurchaseOptions>(PATH+"/purchase-options"+buildQuery({patient_id:patientId,department_id:department||undefined}),
    "بارگذاری گزینه‌های خرید ناموفق بود");
  const available=options.data?.services??[];
  const viewCourses=(options.data?.courses??[]).filter(item=>units.length===1&&units[0].service===item.service_id);
  const totalUnits=units.reduce((sum,unit)=>sum+Number(unit.count),0);
  const valid=title.trim()&&reference.trim()&&Number(price)>0&&Number(fee)<=Number(price)&&totalUnits<=100
    &&units.every(unit=>available.some(service=>service.id===unit.service)&&Number(unit.count)>=1&&Number(unit.weight)>=1)
    &&new Set(units.map(unit=>unit.service)).size===units.length;
  function patch(id:number,values:Partial<UnitInput>){
    setUnits(current=>current.map(unit=>unit.id===id?{...unit,...values}:unit));
  }
  async function save(event:FormEvent){
    event.preventDefault();
    if(!valid||busy)return;
    setBusy(true);setError("");
    const body={patient_id:patientId,department_id:department||null,course_id:course||null,reference:reference.trim(),
      title:title.trim(),price_irr:Number(price),agreed_cancellation_fee_irr:Number(fee),expires_on_tehran:expiry||null,
      services:units.map(unit=>({service_id:unit.service,count:Number(unit.count),weight:Number(unit.weight)}))};
    try{
      const res=await apiJson<{id:string}>(PATH,{method:"POST",body,idempotencyKey:idem.keyFor(body),fallbackMessage:"ثبت توافق خرید ناموفق بود"});
      if(res.ok)onCreated(res.data.id);else setError(res.message);
    }finally{setBusy(false);}
  }
  return <form className="space-y-3 border-y border-[var(--ds-border)] py-3" onSubmit={event=>void save(event)} aria-label="توافق خرید بسته">
    <div className="grid gap-3 sm:grid-cols-2">
      <label><span className="ds-field-label">عنوان بسته</span><input required className="ds-input" value={title} maxLength={120}
        onChange={event=>setTitle(event.target.value)} disabled={busy}/></label>
      <label><span className="ds-field-label">شماره یا مرجع توافق</span><input required className="ds-input" value={reference} maxLength={160}
        onChange={event=>setReference(normalizeInputDigits(event.target.value))} disabled={busy}/></label>
      <SelectMenu label="بخش" value={department} disabled={busy||options.loading} onChange={value=>{
        setDepartment(value);setCourse("");setUnits(current=>current.map(unit=>({...unit,service:""})));
      }} options={[optionsBoth(options.data?.allow_unassigned?"بدون بخش":"انتخاب بخش"),...(options.data?.departments??[])
        .map(row=>({value:row.id,label:row.department_name}))]}/>
      <JalaliDateField label="تاریخ اعتبار (اختیاری)" testId="package-expiry" allowClear value={expiry} onChange={setExpiry} disabled={busy}/>
      <label><span className="ds-field-label">مبلغ توافق‌شده (تومان)</span><MoneyInput valueIrr={price} minIrr={0}
        maxIrr={999_999_999_999} onValueIrrChange={setPrice} disabled={busy}/></label>
      <label><span className="ds-field-label">هزینه توافق‌شده لغو (تومان)</span><MoneyInput valueIrr={fee}
        maxIrr={999_999_999_999} onValueIrrChange={setFee} disabled={busy} placeholder="0"/></label>
    </div>
    {units.map((unit,index)=><div className="grid items-end gap-3 sm:grid-cols-[2fr_1fr_1fr_auto]" key={unit.id}>
      <SelectMenu label={`خدمت ${index+1}`} value={unit.service} searchable disabled={busy||options.loading} onChange={service=>{
        patch(unit.id,{service});setCourse("");
      }} options={available.filter(row=>row.id===unit.service||!units.some(other=>other.service===row.id))
        .map(row=>({value:row.id,label:row.service_name}))}/>
      <label><span className="ds-field-label">تعداد جلسه</span><input className="ds-input" inputMode="numeric" dir="ltr" value={unit.count}
        onChange={event=>{const count=normalizeInputDigits(event.target.value);if(/^\d{0,3}$/.test(count))patch(unit.id,{count});}} disabled={busy}/></label>
      <label><span className="ds-field-label">وزن هر جلسه</span><input className="ds-input" inputMode="numeric" dir="ltr" value={unit.weight}
        onChange={event=>{const weight=normalizeInputDigits(event.target.value);if(/^\d{0,5}$/.test(weight))patch(unit.id,{weight});}} disabled={busy}/></label>
      {units.length>1?<Button size="sm" variant="ghost" disabled={busy} onClick={()=>setUnits(current=>current.filter(row=>row.id!==unit.id))}>برداشتن</Button>:null}
    </div>)}
    {viewCourses.length?<SelectMenu label="پیوند به دوره درمانی (اختیاری)" value={course} onChange={setCourse} disabled={busy}
      options={[optionsBoth("بدون پیوند"),...viewCourses.map(row=>({value:row.id,label:row.service_name}))]}/>:null}
    {options.error?<Alert>{options.error.message}</Alert>:null}
    {error?<Alert>{error}</Alert>:null}
    <div className="flex flex-wrap gap-2">
      {available.length>units.length?<Button variant="ghost" disabled={busy} onClick={()=>{setUnits(current=>[...current,{id:nextId,service:"",count:"1",weight:"1"}]);setNextId(v=>v+1);setCourse("");}}>افزودن خدمت</Button>:null}
      <Button type="submit" loading={busy} disabled={!valid||busy}>ثبت پیش‌نویس توافق</Button>
    </div>
  </form>;
}

function PackageLedger({packageId,refresh,canAdjust,canRedeem,onOpenInvoice,onChanged}:{
  packageId:string;refresh:number;canAdjust:boolean;canRedeem:boolean;onOpenInvoice:(id:string)=>void;onChanged:()=>void;
}) {
  const path=`${PATH}/${packageId}`;
  const result=useApiQuery<PackageDetail>(path,"بارگذاری دفتر بسته ناموفق بود",refresh);
  const item=result.data;
  const editable=item?.invoice_status==="POSTED"&&!item.cancellation;
  const candidates=useApiQuery<{items:Candidate[]}>(editable&&canRedeem?path+"/eligible-services":null,"بارگذاری جلسه‌ها ناموفق بود",refresh);
  const [candidate,setCandidate]=useState("");
  const [confirmation,setConfirmation]=useState(false);
  const [reason,setReason]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [message,setMessage]=useState("");
  const idem=useIdempotencyKey();
  if(result.error)return <Alert>{result.error.message}</Alert>;
  if(!item)return <p role="status">در حال دریافت دفتر بسته…</p>;
  const current=item;
  async function change(cancel:boolean){
    if(busy||result.refreshing||!editable)return;
    const body=cancel?{reason:reason.trim(),expected_used_irr:current.used_irr,
      expected_allocated_irr:current.allocated_irr,expected_pending_refund_irr:current.pending_refund_irr}:{service_record_id:candidate};
    setBusy(true);setError("");setMessage("");
    try{
      const res=await apiJson(path+(cancel?"/cancel":"/redeem"),{method:"POST",body,idempotencyKey:idem.keyFor(body),
        fallbackMessage:cancel?"لغو بسته انجام نشد":"مصرف جلسه ثبت نشد"});
      if(res.ok){setCandidate("");setReason("");setConfirmation(false);setMessage(cancel?"لغو بسته در دفتر مالی ثبت شد.":"مصرف جلسه ثبت شد.");idem.reset();onChanged();}
      else setError(res.message);
    }finally{setBusy(false);}
  }
  const amounts:[string,number][]=[["ارزش توافق",item.agreed_irr],["ارزش جلسات مصرف‌شده",item.used_irr],
    ["ارزش جلسات باقی‌مانده طبق توافق",item.unused_contract_irr],["مبلغ قابل پرداخت",item.payable_irr],
    ["وجه تخصیص‌یافته",item.allocated_irr],["مانده بدهی",item.outstanding_irr]];
  if(item.pending_refund_irr)amounts.push(["نیازمند بازپرداخت",item.pending_refund_irr]);
  if(item.refunded_irr)amounts.push(["بازپرداخت ثبت‌شده",item.refunded_irr]);
  return <section className="space-y-3" aria-label="دفتر بسته درمان" data-testid="treatment-package-ledger">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="font-medium">{item.title} <bdi className="ds-hint">{item.agreement_reference}</bdi></p>
      <Button variant="subtle" onClick={()=>onOpenInvoice(item.invoice_id)}>باز کردن صورتحساب بسته</Button>
    </div>
    {item.expires_on_tehran?<p className="ds-hint">اعتبار مصرف تا {formatJalaliFromTehranYmd(item.expires_on_tehran)}</p>:null}
    <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
      {amounts.map(([label,value])=><div key={label}><dt className="ds-hint">{label}</dt>
        <dd className="text-sm font-medium tabular-nums">{formatToman(value)} تومان</dd></div>)}
    </dl>
    {item.cancellation?<Alert tone="info">مبلغ نگه‌داشته‌شده در زمان لغو {formatToman(item.cancellation.retained_irr)} تومان
      و ارزش آزادشده در همان زمان {formatToman(item.cancellation.released_irr)} تومان بود. دلیل لغو {item.cancellation.reason}
      {item.payable_irr!==item.cancellation.retained_irr?<>. تعهد فعلی پس از رسیدگی {formatToman(item.payable_irr)} تومان است.</>:null}</Alert>:null}
    <details className="space-y-2"><summary className="cursor-pointer font-medium">جلسه‌های بسته ({item.units.length})</summary>
      <ol className="divide-y divide-[var(--ds-border)] text-sm">{item.units.map(unit=><li key={unit.ordinal}
        className="flex flex-wrap justify-between gap-2 py-2"><span>{unit.ordinal}. {unit.service_name}</span>
        <span>{formatToman(unit.value_irr)} تومان · {unit.performed_at_utc?formatJalaliDateTime(unit.performed_at_utc):"مصرف‌نشده"}</span></li>)}
      </ol>
    </details>
    {editable&&canRedeem?<div className="flex flex-wrap items-end gap-2">
      {candidates.error?<Alert>{candidates.error.message}</Alert>:candidates.data?.items.length?<><SelectMenu label="جلسه انجام‌شده"
        value={candidate} onChange={setCandidate} disabled={busy} searchable
        options={candidates.data.items.map(row=>({value:row.id,label:`${row.service_name} · ${formatJalaliDateTime(row.occurred_at_utc)}`}))}/>
        <Button disabled={busy||!candidates.data.items.some(row=>row.id===candidate)} onClick={()=>void change(false)}>ثبت مصرف جلسه</Button></>
        :candidates.data?<p className="ds-hint">جلسه انجام‌شده واجد شرایط برای تخصیص وجود ندارد.</p>:null}
    </div>:null}
    {editable&&canAdjust?<div className="space-y-2">
      {confirmation?<><Alert tone="warn">ارزش جلسه‌های مصرف‌شده باقی می‌ماند. هزینه لغو در حد قرارداد و ارزش مصرف‌نشده محاسبه می‌شود.
        بازپرداخت وجه از صورتحساب و به‌صورت جداگانه ثبت می‌شود.</Alert>
        <label><span className="ds-field-label">دلیل لغو</span><input className="ds-input" value={reason} maxLength={500}
          onChange={event=>setReason(event.target.value)} disabled={busy}/></label>
        <div className="flex gap-2"><Button variant="danger" loading={busy} disabled={!reason.trim()||busy} onClick={()=>void change(true)}>
          تأیید لغو بسته</Button><Button variant="ghost" disabled={busy} onClick={()=>setConfirmation(false)}>بازگشت</Button></div></>:
        <Button variant="ghost" disabled={busy} onClick={()=>setConfirmation(true)}>لغو جلسه‌های باقی‌مانده</Button>}
    </div>:null}
    {message?<Alert tone="ok">{message}</Alert>:null}
    {error?<Alert>{error}</Alert>:null}
  </section>;
}

export function useAppointmentPackageCoverage(appointmentId?:string,refresh=0) {
  return useApiQuery<{items:{id:string;title:string;unit_ordinal:number|null;value_irr:number|null}[]}>(
    appointmentId ? PATH+`/appointment/${appointmentId}` : null,"بارگذاری پوشش بسته ناموفق بود",refresh);
}

export function AppointmentPackageCoverage({appointmentId,patientId}:{appointmentId:string;patientId:string}){
  const {me}=useSession();
  const result=useAppointmentPackageCoverage(appointmentId);
  if(!result.data?.items.length)return null;
  return <section className="space-y-2" aria-label="پوشش بسته درمان">
    {result.data.items.map(item=><p className="text-sm" key={item.id}><Link className="underline"
      href={`/finance?patient=${patientId}&package=${item.id}`} onClick={event=>{
        if(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)return;
        const notes=event.currentTarget.closest('[role="dialog"]')?.querySelector('[data-testid="appointment-notes-toggle"]');
        rememberWorkspace(me?.account_id,event.currentTarget.href,appointmentId,
          {kind:"appointment",patientId,notes:notes?.getAttribute("aria-expanded")==="true"},event.currentTarget);
      }}>{item.title}</Link>{" · "}
      {item.unit_ordinal?`جلسه ${item.unit_ordinal} ثبت شده · ${formatToman(item.value_irr??0)} تومان`:"واجد شرایط استفاده هنگام ثبت جلسه"}</p>)}
  </section>;
}
