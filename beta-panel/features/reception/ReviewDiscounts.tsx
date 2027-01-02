"use client";
import {useState} from "react";
import {useSession} from "@/components/session/SessionProvider";
import {P} from "@/lib/permissions";
import {allocateFixedDiscountIrr} from "@/lib/checkout-intent";
import {formatToman} from "@/lib/format/money";
import {MoneyInput} from "@/components/forms/MoneyInput";
import {Button} from "@/components/ui/Button";
import {SegmentedControl} from "@/components/forms/SegmentedControl";
import type {CartPatientSlot} from "./multi-patient-cart";
export type DeskDiscount={mode:"none"|"fixed"|"percent";fixed:number;bps:number};
export const EMPTY_DISCOUNT:DeskDiscount={mode:"none",fixed:0,bps:0};
export function ReviewDiscounts({slots,discounts,onChange,disabled}:{slots:CartPatientSlot[];discounts:Record<string,DeskDiscount>;onChange:(value:Record<string,DeskDiscount>)=>void;disabled:boolean}){
 const {can}=useSession();const [mode,setMode]=useState<"fixed"|"percent">("fixed");const [amount,setAmount]=useState(0);const [bps,setBps]=useState(0);
 const gross=slots.map(slot=>slot.lines.reduce((a,l)=>a+l.priceIrr,0));const total=gross.reduce((a,b)=>a+b,0);
 const cut=slots.reduce((a,slot,i)=>{const d=discounts[slot.patient.patient_profile_id];return a+(!can(P.financeDiscount)||!d?0:d.mode==="fixed"?Math.min(gross[i],d.fixed):slot.lines.reduce((sum,l)=>sum+Math.floor(l.priceIrr*d.bps/10000),0));},0);
 function apply(){const allocated=allocateFixedDiscountIrr(gross,amount);const next={...discounts};slots.forEach((s,i)=>{next[s.patient.patient_profile_id]=mode==="fixed"?{mode,fixed:allocated[i],bps:0}:{mode,fixed:0,bps};});onChange(next);}
 return <section className="ds-card p-4 space-y-3" data-testid="desk-group-review"><h2 className="ds-section-title">جمع کل پذیرش</h2><p className="ds-hint">برای هر بیمار صورتحساب و رسید مستقل صادر می‌شود.</p><div className="flex justify-between"><span>جمع ناخالص</span><b>{formatToman(total)} تومان</b></div><div className="flex justify-between"><span>تخفیف کل</span><b>{formatToman(cut)} تومان</b></div><div className="flex justify-between border-t border-[var(--ds-border)] pt-3"><span>قابل پرداخت کل</span><b>{formatToman(total-cut)} تومان</b></div>{can(P.financeDiscount)?<div className="space-y-2 border-t border-[var(--ds-border)] pt-3"><h3 className="font-semibold">تخفیف برای همه بیماران باقی‌مانده</h3><SegmentedControl label="نوع تخفیف گروه" value={mode} options={[{value:"fixed",label:"مبلغ ثابت"},{value:"percent",label:"درصدی"}]} onChange={setMode}/>{mode==="fixed"?<MoneyInput valueIrr={amount||""} maxIrr={total} onValueIrrChange={v=>setAmount(v||0)}/>:<input className="ds-input" aria-label="درصد تخفیف گروه" type="number" min={0} max={100} value={bps/100} onChange={e=>setBps(Math.round(Math.min(100,Math.max(0,Number(e.target.value)||0))*100))}/>}<p className="ds-hint">اعمال تخفیف گروه جایگزین تخفیف‌های قبلی این بیماران می‌شود.</p><Button variant="ghost" disabled={disabled || total<=0} onClick={apply} data-testid="desk-group-discount-apply">اعمال تخفیف گروه</Button></div>:null}</section>;
}
