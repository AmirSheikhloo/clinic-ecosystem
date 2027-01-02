"use client";
import {VisitWarning} from "./DeskLines";
import {chargeRows} from "./desk-group";
import { Icon } from "@/components/ui/Icon";
import { formatToman } from "@/lib/format/money";
import { FEATURE_FLAGS } from "@/lib/feature-flags";
import { CartRowActions } from "./CartRowActions";
import type { CartPatientSlot } from "./multi-patient-cart";

type Props = {
  slots: CartPatientSlot[];
  activePatientId: string | null;
  onSelectPatient: (patientId: string) => void;
  onRemovePatient?: (patientId: string) => void;
  disabled?: boolean;
};

/** Compact navigation only; no hidden checkout, cash collection or invented financial bindings. */
export function MultiPatientCartPanel({slots,activePatientId,onSelectPatient,onRemovePatient,disabled}:Props) {
  if (!FEATURE_FLAGS.multiPatientCart) return null;
  const total=slots.reduce((sum,slot)=>sum+chargeRows(slot.lines).reduce((a,line)=>a+line.priceIrr,0),0);
  return <section className="ds-card p-4 space-y-3" aria-label="بیماران پذیرش" data-testid="multi-patient-cart">
    <div className="flex items-center justify-between gap-3">
      <h2 className="ds-section-title flex items-center gap-2"><Icon name="patients" size="sm"/> بیماران پذیرش</h2>
      <span className="desk-cart-count">{slots.length} بیمار</span>
    </div>
    <ul className="desk-multi-patient-list" data-testid="multi-patient-slots">
      {slots.map(slot=>{
        const id=slot.patient.patient_profile_id,active=id===activePatientId;
        const name=slot.patient.first_name+" "+slot.patient.last_name;
        return <li key={id} className="desk-multi-patient-row" data-active={active} data-testid="multi-patient-slot">
          <div role="button" tabIndex={disabled?-1:0} onKeyDown={e=>{if(!disabled&&e.target===e.currentTarget&&(e.key==="Enter"||e.key===" ")){e.preventDefault();onSelectPatient(id)}}} className="desk-multi-patient-select" aria-pressed={active} aria-disabled={disabled}
            onClick={()=>!disabled&&onSelectPatient(id)} data-testid="multi-patient-select">
            <span className="desk-multi-avatar"><Icon name={active?"check":"user"} size="sm"/></span>
            <span className="min-w-0"><span className="desk-multi-name">{name} {slot.lines.some(l=>l.warning)&&<VisitWarning/>}</span><span className="desk-multi-subtitle">{slot.lines.length} خدمت {active?<span className="desk-multi-current">· در حال ویرایش</span>:null}</span></span>
            <span className="desk-multi-total tabular-nums">{formatToman(chargeRows(slot.lines).reduce((sum,line)=>sum+line.priceIrr,0))} تومان</span>
          </div>
          {onRemovePatient ? <CartRowActions inline label={name} disabled={disabled} onRemove={()=>onRemovePatient(id)} removeMessage="اطلاعات موقت این بیمار از سبد حذف می‌شود. نوبت‌ها و پرداخت‌های ثبت‌شده باقی می‌مانند." testId="multi-patient-actions"/>:null}
        </li>;
      })}
    </ul>
    <div className="flex justify-between gap-2 border-t border-[var(--ds-border)] pt-3 font-semibold"><span>جمع خدمات بیماران</span><span className="tabular-nums">{formatToman(total)} تومان</span></div>
  </section>;
}
