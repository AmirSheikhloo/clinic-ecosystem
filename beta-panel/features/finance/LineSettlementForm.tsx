"use client";
import { useRef, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { MoneyInput } from "@/components/forms/MoneyInput";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { TextAreaField } from "@/components/forms/TextAreaField";
import { Button } from "@/components/ui/Button";
import { apiJson, buildQuery } from "@/lib/api";
import { formatToman } from "@/lib/format/money";
import { normalizeInputDigits } from "@/lib/format/digits";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { useApiQuery } from "@/lib/use-api-query";
import { REFUND_REASONS } from "./finance-reasons";
import { previewSettlement, type SettlementState } from "./line-settlement";

const DISCOUNT_REASONS=[
  {code:"MANAGER_APPROVED",labelFa:"تخفیف با تأیید مدیر"},
  {code:"STAFF_COURTESY",labelFa:"تخفیف حمایتی یا مناسبتی"},
  {code:"PACKAGE_ADJUST",labelFa:"تخفیف بسته خدماتی"},
  {code:"OTHER",labelFa:"سایر"},
];
type Props={invoiceId:string;lineId:string;state:SettlementState;initialOperation:"DISCOUNT"|"REFUND";
  draft?:boolean;draftGross?:number;canDiscount:boolean;canRefund:boolean;allowPos:boolean;disabled:boolean;
  onBusy:(busy:boolean)=>void;onDone:(message:string)=>void;onCancel:()=>void;testPrefix?:string};

type ShareOption = {
  staff_profile_id:string; staff_name:string; rule_id:string; rule_kind:"PERCENT_BPS"|"FIXED_IRR";
  rule_value:string; default_policy:"AFFECTS_SHARE"|"CLINIC_FUNDED";
};

export function LineSettlementForm({invoiceId,lineId,state,initialOperation,draft=false,draftGross,canDiscount,canRefund,allowPos,disabled,onBusy,onDone,onCancel,testPrefix="finance-drawer"}:Props) {
  const [operation,setOperation]=useState(initialOperation);
  const [amount,setAmount]=useState(0);
  const [reason,setReason]=useState("");
  const [note,setNote]=useState("");
  const [notesOpen,setNotesOpen]=useState(false);
  const [percent,setPercent]=useState<string|null>(null);
  const [timing,setTiming]=useState<"later"|"now">("later");
  const [method,setMethod]=useState("CASH");
  const [confirmed,setConfirmed]=useState(false);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [beneficiary,setBeneficiary]=useState("");
  const [sharePolicy,setSharePolicy]=useState("INHERIT");
  const [shareReason,setShareReason]=useState("");
  const [shareConsent,setShareConsent]=useState("");
  const candidates=useApiQuery<{items:ShareOption[];invoice_version:number}>(draft&&canDiscount
    ? "/api/v1/finance/discounts/share-terms"+buildQuery({invoice_id:invoiceId,invoice_line_id:lineId}) : null,
  "بارگذاری مبنای سهم درمانگر ناموفق بود");
  const inFlight=useRef(false);
  const idem=useIdempotencyKey();
  const basis=draft&&typeof draftGross==="number" ? {...state,payable_irr:draftGross} : state;
  const preview=previewSettlement(basis,operation,amount);
  const candidate=candidates.data?.items.find(item=>item.staff_profile_id===beneficiary);
  const needsConsent=sharePolicy==="AFFECTS_SHARE"&&candidate?.default_policy==="CLINIC_FUNDED";
  const validElection=!beneficiary||Boolean(candidate&&candidates.data&&!candidates.loading&&!candidates.refreshing&&!candidates.error
    &&shareReason.trim()&&(!needsConsent||shareConsent.trim()));
  const effectivePolicy=sharePolicy==="INHERIT" ? candidate?.default_policy : sharePolicy;
  let share:bigint|null=null;
  if(candidate&&basis.payable_irr>0&&Number.isSafeInteger(basis.payable_irr)){
    const gross=BigInt(basis.payable_irr);
    const eligible=effectivePolicy==="CLINIC_FUNDED" ? gross : BigInt(preview.payable);
    const denominator=candidate.rule_kind==="FIXED_IRR" ? gross : BigInt(10000);
    const twice=BigInt(2);
    share=(twice*BigInt(candidate.rule_value)*eligible+denominator)/(twice*denominator);
  }
  const actualMoneyOut=operation==="REFUND"||(!draft&&preview.moneyOut>0&&timing==="now");
  const needsRefundPermission=operation==="REFUND"||preview.moneyOut>0;
  const valid=amount>0&&amount<=preview.max&&!!reason&&(reason!=="OTHER"||!!note.trim())&&validElection&&
    (!needsRefundPermission||canRefund)&&(!actualMoneyOut||confirmed)&&
    (operation==="DISCOUNT"?canDiscount:canRefund);
  const reasons=operation==="DISCOUNT"?DISCOUNT_REASONS:REFUND_REASONS;
  const displayPercent=percent??(basis.payable_irr?String(Math.round(amount/basis.payable_irr*10000)/100):"0");
  function resetChoice(next:"DISCOUNT"|"REFUND"){
    setOperation(next);setAmount(0);setPercent(null);setReason("");setNote("");setNotesOpen(false);setConfirmed(false);setTiming("later");setError(null);
  }
  function changeAmount(next:number|""){
    setAmount(next||0);setPercent(null);setConfirmed(false);
  }
  function changePercent(raw:string){
    const normalized=normalizeInputDigits(raw).replace("٫",".");
    if(!/^\d{0,3}(?:\.\d{0,2})?$/.test(normalized))return;
    const n=Math.min(100,Number(normalized)||0);
    const bps=Math.round(n*100);
    const irr=Number((BigInt(basis.payable_irr)*BigInt(bps)+BigInt(5000))/BigInt(10000));
    setPercent(Number(normalized)>100?"100":normalized);setAmount(irr);setConfirmed(false);
  }
  async function submit(){
    if(!valid||disabled||inFlight.current)return;
    inFlight.current=true;setSaving(true);onBusy(true);setError(null);
    const policyDraft=candidate&&candidates.data ? {staff_profile_id:candidate.staff_profile_id,rule_id:candidate.rule_id,
      expected_invoice_version:candidates.data.invoice_version,policy:sharePolicy,
      reason:shareReason.trim(),authorization_reference:shareConsent.trim()||null} : null;
    const payload=draft?{invoice_id:invoiceId,invoice_line_id:lineId,discount_scope:"LINE",calculation_kind:"FIXED_IRR",
      requested_value:amount,reason_code:reason,...(policyDraft?{share_policy:policyDraft}:{})}:
      {invoice_id:invoiceId,invoice_line_id:lineId,operation,amount_irr:amount,refund_method:actualMoneyOut?method:null,reason_code:reason,reason_text:note.trim(),expected:state,confirm_money_out:actualMoneyOut&&confirmed};
    try{
      const result=await apiJson(draft?"/api/v1/finance/discounts":"/api/v1/finance/line-settlement",{method:"POST",body:payload,idempotencyKey:idem.keyFor(payload),fallbackMessage:"ثبت عملیات مالی ناموفق بود"});
      if(!result.ok){setError(result.message);return;}
      idem.reset();onDone(operation==="REFUND"?"استرداد وجه ثبت شد":preview.moneyOut>0&&!actualMoneyOut?"تخفیف ثبت شد؛ وجه به بازپرداخت نیاز دارد":preview.moneyOut>0?"تخفیف و استرداد ثبت شد":"تخفیف ثبت شد");
    }finally{inFlight.current=false;setSaving(false);onBusy(false);}
  }
  const lock=disabled||saving;
  return <section className="space-y-3 rounded-xl border border-[var(--ds-border)] p-3" data-testid={testPrefix+"-op"}>
    <h3 className="ds-section-title">{operation==="DISCOUNT"?"ثبت تخفیف":"استرداد وجه"}</h3>
    {!draft&&canDiscount&&canRefund&&state.payable_irr>0&&state.refundable_irr>0&&state.pending_irr===0?<div className="ds-drawer-actions">
      <Button variant={operation==="DISCOUNT"?"primary":"subtle"} disabled={lock} onClick={()=>resetChoice("DISCOUNT")}>تخفیف</Button>
      <Button variant={operation==="REFUND"?"warning":"subtle"} disabled={lock} onClick={()=>resetChoice("REFUND")}>استرداد</Button>
    </div>:null}
    {operation==="DISCOUNT"?<div className="grid grid-cols-2 gap-2">
      <label className="text-sm"><span className="ds-field-label">درصد تخفیف:</span><input className="ds-input tabular-nums" dir="ltr" inputMode="decimal" value={displayPercent} disabled={lock} onFocus={e=>e.currentTarget.select()} onChange={e=>changePercent(e.target.value)} onBlur={()=>setPercent(null)} data-testid={testPrefix+"-discount-percent"}/></label>
      <label className="text-sm"><span className="ds-field-label">مبلغ تخفیف (تومان):</span><MoneyInput valueIrr={amount||""} maxIrr={preview.max} disabled={lock} onValueIrrChange={changeAmount} data-testid={testPrefix+"-amount"}/></label>
    </div>:<><Button variant="navigation" disabled={lock||preview.max<=0} className="w-full justify-between" onClick={()=>changeAmount(preview.max)} data-testid={testPrefix+"-refund-all"}>{state.pending_irr>0?"کل وجه باقی‌مانده برای بازپرداخت":"کل مبلغ قابل استرداد"} · {formatToman(preview.max)} تومان</Button>
      <label className="block text-sm"><span className="ds-field-label">مبلغ استرداد (تومان):</span><MoneyInput valueIrr={amount||""} maxIrr={preview.max} disabled={lock} onValueIrrChange={changeAmount} data-testid={testPrefix+"-amount"}/></label></>}
    <dl className="rounded-lg bg-[var(--ds-surface-muted)] p-3 space-y-2 text-sm tabular-nums">
      <div className="flex justify-between gap-2"><dt>{operation==="DISCOUNT"?"مبلغ فعلی خدمت:":"مبلغ قابل استرداد:"}</dt><dd className={amount>0?"line-through":""}>{formatToman(preview.max)} تومان</dd></div>
      <div className="flex justify-between gap-2"><dt>{operation==="DISCOUNT"?"مبلغ نهایی:":"مانده قابل استرداد:"}</dt><dd className="font-bold">{formatToman(operation==="DISCOUNT"?preview.payable:state.refundable_irr-preview.applied)} تومان</dd></div>
      <div className="flex justify-between gap-2"><dt>مانده قابل پرداخت:</dt><dd>{formatToman(preview.outstanding)} تومان</dd></div>
      {operation==="DISCOUNT"&&preview.moneyOut>0?<div className="flex justify-between gap-2 font-semibold text-[var(--ds-warning)]"><dt>وجه قابل عودت:</dt><dd>{formatToman(preview.moneyOut)} تومان</dd></div>:null}
    </dl>
    {draft&&candidates.data?.items.length ? <details className="space-y-2 text-sm" data-testid={testPrefix+"-share-policy"}>
      <summary className="cursor-pointer font-medium">سیاست تخفیف برای سهم همین خدمت</summary>
      <div className="grid gap-2 sm:grid-cols-2">
        <SelectMenu label="درمانگر" value={beneficiary} options={[{value:"",label:"بدون ثبت استثنا"},
          ...candidates.data.items.map(item=>({value:item.staff_profile_id,label:item.staff_name}))]}
          disabled={lock} onChange={value=>{setBeneficiary(value);setSharePolicy("INHERIT");setShareConsent("");}} />
        {candidate ? <SelectMenu label="سیاست تخفیف" value={sharePolicy} options={[
          {value:"INHERIT",label:"مطابق تنظیمات کلینیک"},
          {value:"CLINIC_FUNDED",label:"تخفیف بر عهده کلینیک"},
          {value:"AFFECTS_SHARE",label:"تخفیف در محاسبه سهم درمانگر لحاظ شود"},
        ]} disabled={lock} onChange={setSharePolicy} /> : null}
      </div>
      {candidate ? <div className="space-y-2">
        <p className="ds-hint" data-testid={testPrefix+"-share-preview"}>سهم قراردادی {share===null?"—":formatToman(share)} تومان
          {preview.payable===0&&share!==null ? <span> · سهم تأمین‌شده توسط کلینیک {formatToman(share)} تومان</span> : null}
        </p>
        <label className="block"><span className="ds-field-label">دلیل ثبت سیاست</span>
          <input className="ds-input" value={shareReason} maxLength={500} disabled={lock} onChange={event=>setShareReason(event.target.value)} />
        </label>
        {needsConsent ? <label className="block"><span className="ds-field-label">مرجع درخواست یا رضایت درمانگر</span>
          <input className="ds-input" value={shareConsent} maxLength={200} disabled={lock} onChange={event=>setShareConsent(event.target.value)} />
        </label> : null}
      </div> : null}
    </details> : null}
    {operation==="DISCOUNT"&&preview.moneyOut>0&&!draft?<SelectMenu label="زمان بازپرداخت وجه:" value={timing} options={[{value:"later",label:"هنوز وجه بازنگشته است"},{value:"now",label:"وجه اکنون بازگردانده شد"}]} disabled={lock||!canRefund} onChange={v=>{setTiming(v as "later"|"now");setConfirmed(false);}} testId={testPrefix+"-refund-timing"}/>:null}
    {actualMoneyOut?<SelectMenu label="روش بازگرداندن وجه:" value={method} options={[{value:"CASH",label:"نقدی"},{value:"MANUAL_CARD_TRANSFER",label:"کارت‌به‌کارت"},...(allowPos?[{value:"POS",label:"کارت‌خوان (آزمایشی)"}]:[])]} disabled={lock} onChange={v=>{setMethod(v);setConfirmed(false);}} testId={testPrefix+"-refund-method"}/>:null}
    <SelectMenu label={operation==="DISCOUNT"?"دلیل تخفیف:":"دلیل استرداد:"} value={reason} options={[{value:"",label:"انتخاب کنید"},...reasons.map(r=>({value:r.code,label:r.labelFa}))]} disabled={lock} onChange={v=>{setReason(v);setConfirmed(false);}} testId={testPrefix+"-reason"}/>
    <Button variant="subtle" size="sm" className="w-full justify-between" disabled={lock} aria-expanded={notesOpen||reason==="OTHER"} onClick={()=>setNotesOpen(v=>!v)}>{reason==="OTHER"?"توضیحات تکمیلی (الزامی)":"توضیحات تکمیلی (اختیاری)"} {notesOpen||reason==="OTHER"?"−":"+"}</Button>
    {notesOpen||reason==="OTHER"?<TextAreaField rows={2} maxLength={400} value={note} disabled={lock} onChange={e=>{setNote(e.target.value);setConfirmed(false);}} data-testid={testPrefix+"-reason-text"}/>:null}
    {actualMoneyOut?<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={lock} onChange={e=>setConfirmed(e.target.checked)} data-testid={testPrefix+"-approve"}/> تأیید می‌کنم {formatToman(preview.moneyOut)} تومان واقعاً به بیمار بازگردانده شده است.</label>:null}
    {needsRefundPermission&&!canRefund?<Alert tone="warn">برای این مبلغ، مجوز استرداد لازم است.</Alert>:null}
    {error?<Alert tone="danger">{error}</Alert>:null}
    <div className="ds-drawer-actions"><Button variant={actualMoneyOut?"warning":"primary"} loading={saving} disabled={lock||!valid} onClick={()=>void submit()} data-testid={testPrefix+"-submit"}>{operation==="REFUND"?"تأیید استرداد":"ثبت تخفیف"}</Button><Button variant="cancel" disabled={lock} onClick={onCancel}>انصراف</Button></div>
  </section>;
}
