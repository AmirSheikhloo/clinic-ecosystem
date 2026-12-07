"use client";

import Link from "next/link";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { Alert } from "@/components/feedback/Alert";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { useSession } from "@/components/session/SessionProvider";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { apiJson, buildQuery } from "@/lib/api";
import { formatJalaliDateTime } from "@/lib/format/jalali";
import { formatToman } from "@/lib/format/money";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { continueWorkspace, startWorkspaceReturn, workspaceReturnHref } from "@/lib/workspace-return";

type Target="COMPLETED"|"CANCELLED"|"NO_SHOW";
type Effect="FINANCE"|"COURSE"|"SHARE"|"STOCK"|"PACKAGE";
type Review={
  id:string;state:"AWAITING_EFFECTS"|"APPLIED";assessment:"ACTUAL"|"ERRONEOUS";evidence_reference:string;
  requested_status:Target;recorded_at_utc:string;
};
type Plan={
  plan_token:string;appointment:{aggregate_version:number;patient_id:string};performance:{occurred_at_utc:string};
  facts:{
    finance:{id:string;invoice_id:string;line_kind:string;obligation:number;allocated:number;corrected_package_payable:number|null}[];
    course:{id:string;course_id:string;session_no:number}[];
    stock:{id:string;quantity:number;returned:number}[];
    share:{id:string;net:number}[];
    historical_share:{id:string}[];clinical:boolean;
  };
  pending_effects:Effect[];history:Review[];charge_release_required:boolean;
};
type Result={id:string;state:Review["state"];pending_effects:Effect[]};
const copy:Record<Effect,string>={
  FINANCE:"تعیین تکلیف صورتحساب و تخصیص‌های واقعی",
  COURSE:"بازبینی جلسه و بازگرداندن ظرفیت دوره در صورت ثبت اشتباه",
  SHARE:"برگشت سهم شناسایی‌شده با اتصال به منبع",
  STOCK:"ثبت برگشت موجودی یا مستندکردن مصرف واقعی",
  PACKAGE:"تعیین تکلیف واحد مصرف‌شده و گردش بسته",
};

export function ExceptionalCorrectionView({appointmentId}:{appointmentId:string}){
  const {can,status,me}=useSession();
  const search=useSearchParams();
  const hint=search.get("target");
  const [assessment,setAssessment]=useState<Review["assessment"]>("ACTUAL");
  const [target,setTarget]=useState<Target>(hint==="NO_SHOW"?"NO_SHOW":"CANCELLED");
  const [reason,setReason]=useState("");
  const [evidence,setEvidence]=useState("");
  const [confirmRelease,setConfirmRelease]=useState(false);
  const [stockEvidence,setStockEvidence]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [result,setResult]=useState<Result|null>(null);
  const [resume,setResume]=useState<Review|null>(null);
  const idem=useIdempotencyKey();
  const allowed=status==="ready"&&can(P.appointmentsDetails)&&can(P.appointmentsCorrectStatus);
  const path=`/api/v1/appointments/${appointmentId}/exceptional-review`;
  const targetStatus=assessment==="ACTUAL"?"COMPLETED":target;
  const query=useApiQuery<Plan>(allowed&&result?.state!=="APPLIED"?path+buildQuery({assessment,target_status:targetStatus}):null,
    "بارگذاری طرح اصلاح ناموفق بود");
  const plan=query.data;
  const returnHref=workspaceReturnHref(me?.account_id);
  async function submit(){
    if(busy||!plan||query.loading||query.refreshing||query.error||!reason.trim()||!evidence.trim())return;
    setBusy(true);setError("");
    const body={target_status:targetStatus,assessment,expected_version:plan.appointment.aggregate_version,plan_token:plan.plan_token,
      reason:reason.trim(),evidence_reference:evidence.trim(),confirm_financial_release:confirmRelease,stock_movement_evidence:stockEvidence.trim()||null,resume_review_id:resume?.id??null};
    try{
      const response=await apiJson<Result>(path,{method:"POST",body,idempotencyKey:idem.keyFor(body),fallbackMessage:"ثبت اصلاح ناموفق بود"});
      if(response.ok){
        setResult(response.data);idem.reset();query.reload();
      }else setError(response.message);
    }finally{setBusy(false);}
  }
  return <main className="space-y-5" data-testid="exceptional-correction-page">
    <PageHeader title="اصلاح استثنایی نوبت" description="ثبت نتیجه رسیدگی با بررسی سوابق مالی، انبار و درمان."
      actions={<Link className="ds-btn ds-btn-navigation" href={returnHref??"/appointments"} scroll={false} onClick={()=>startWorkspaceReturn(me?.account_id)}>
        {returnHref?"بازگشت به نمای قبلی":"مدیریت نوبت‌ها"}</Link>}/>
    {status==="loading"?<p role="status">در حال بررسی دسترسی…</p>:!allowed?<Alert>مجوز بررسی استثنایی نوبت لازم است.</Alert>:null}
    {allowed&&result?.state==="APPLIED"?<Alert tone="ok">نتیجه بررسی ثبت شد و سوابق اولیه حفظ شدند.</Alert>:null}
    {allowed&&result?.state!=="APPLIED"?<section className="ds-card space-y-4 p-4 sm:p-6" aria-label="طرح اصلاح">
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectMenu label="نتیجه بررسی انجام خدمت" value={assessment} disabled={busy||!!resume}
          options={[{value:"ACTUAL",label:"خدمت واقعاً انجام شده"},{value:"ERRONEOUS",label:"انجام خدمت به اشتباه ثبت شده"}]}
          onChange={value=>{setAssessment(value as Review["assessment"]);setResult(null);setError("");setConfirmRelease(false);}}/>
        {assessment==="ERRONEOUS"?<SelectMenu label="وضعیت عملیاتی پس از رسیدگی" value={target} disabled={busy||!!resume}
          options={[{value:"CANCELLED",label:"لغوشده"},{value:"NO_SHOW",label:"انجام‌نشده"}]}
          onChange={value=>{setTarget(value as Target);setResult(null);setError("");setConfirmRelease(false);}}/>:null}
      </div>
      {query.error?<Alert>{query.error.message}</Alert>:query.loading?<p role="status">در حال دریافت سوابق…</p>:null}
      {plan&&!query.error?<><div className="space-y-2" data-testid="exceptional-plan-facts">
        <p className="font-medium">انجام ثبت‌شده در {formatJalaliDateTime(plan.performance.occurred_at_utc)}</p>
        {plan.facts.finance.map(row=><p className="text-sm" key={row.id}>
          <Link className="underline" href={`/finance?invoice=${row.invoice_id}`} onClick={event=>{
            if(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)return;
            continueWorkspace(me?.account_id,plan.appointment.patient_id,event.currentTarget.href,row.invoice_id);
          }}>مشاهده صورتحساب مرتبط</Link>
          {" · "}تعهد {formatToman(row.obligation)} تومان · تخصیص {formatToman(row.allocated)} تومان
          {assessment==="ERRONEOUS"&&row.corrected_package_payable!=null?
            <> · تعهد بسته پس از اصلاح {formatToman(row.corrected_package_payable)} تومان</>:null}</p>)}
        {plan.facts.course.map(row=><p className="text-sm" key={row.id}>جلسهٔ {row.session_no} دوره درمانی</p>)}
        {plan.facts.stock.length?<p className="text-sm">{plan.facts.stock.length} گردش مصرف انبار</p>:null}
        {plan.facts.share.length||plan.facts.historical_share.length?<p className="text-sm">سوابق سهم درمانگر</p>:null}
        {plan.facts.clinical?<p className="text-sm">یادداشت بالینی محفوظ می‌ماند.</p>:null}
      </div>
      {plan.pending_effects.length?<Alert tone="warn">موارد نیازمند رسیدگی پیش از اعمال نتیجه
        <ul className="mt-2 list-disc ps-5">{plan.pending_effects.map(effect=><li key={effect}>{copy[effect]}</li>)}</ul></Alert>:null}
      {result?.state==="AWAITING_EFFECTS"?<Alert tone="info">پرونده رسیدگی ذخیره شد. پس از ثبت آثار لازم، طرح را دوباره بررسی کنید.</Alert>:null}
      {plan.history.filter(row=>row.state==="AWAITING_EFFECTS"&&row.requested_status===targetStatus).map(row=><Button size="sm" variant="subtle" key={row.id}
        onClick={()=>{setResume(row);setEvidence(row.evidence_reference);setResult(null);}}>ادامه رسیدگی {formatJalaliDateTime(row.recorded_at_utc)}</Button>)}
      <div className="grid gap-3 sm:grid-cols-2">
        <label><span className="ds-field-label">دلیل مستند</span><input className="ds-input" maxLength={500}
          value={reason} disabled={busy} onChange={event=>setReason(event.target.value)}/></label>
        <label><span className="ds-field-label">مرجع مدرک</span><input className="ds-input" maxLength={200}
          value={evidence} disabled={busy||!!resume} onChange={event=>setEvidence(event.target.value)}/></label>
        {assessment==="ERRONEOUS"&&plan.facts.stock.some(row=>row.returned!==row.quantity)?<label className="sm:col-span-2">
          <span className="ds-field-label">مدرک مصرف واقعی اقلام باقی‌مانده (در صورت احراز)</span>
          <input className="ds-input" maxLength={200} value={stockEvidence} disabled={busy}
            onChange={event=>setStockEvidence(event.target.value)}/></label>:null}
      </div>
      {plan.charge_release_required?<label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={confirmRelease} disabled={busy} onChange={event=>setConfirmRelease(event.target.checked)}/>
        تأیید می‌کنم هزینه برای این انجامِ اشتباه ثبت شده و باید آزاد شود. وجه برگشتی جداگانه ثبت می‌شود.
      </label>:null}
      {error?<Alert>{error} <Button size="sm" variant="ghost" onClick={query.reload}>تازه‌کردن طرح</Button></Alert>:null}
      <div className="flex flex-wrap gap-2">
        <Button variant="warning" loading={busy} disabled={busy||query.refreshing||!reason.trim()||!evidence.trim()}
          onClick={()=>void submit()}>{assessment==="ACTUAL"?"ثبت تأیید انجام واقعی":"ثبت نتیجه طرح اصلاح"}</Button>
        {resume?<Button variant="ghost" disabled={busy} onClick={()=>{setResume(null);setEvidence("");}}>بستن ادامه رسیدگی</Button>:null}
      </div></>:null}
    </section>:null}
  </main>;
}
