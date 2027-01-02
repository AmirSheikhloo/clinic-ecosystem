import { refundableForApply } from "./receipt-allocation";

export type SettlementState = { payable_irr:number; paid_irr:number; refundable_irr:number; pending_irr:number };
type Line={id:string;patient_payable_amount:number;adjustment_delta_irr?:number};
type Entry={invoice_line_id:string;allocation_kind:string;amount_irr:number;payment_method:string;original_payment_method?:string;refundable_irr?:number;reversed_irr?:number;refunded_irr?:number};

export function readSettlementState(line:Line,history:Entry[]): SettlementState | null {
  const payable=line.patient_payable_amount+(line.adjustment_delta_irr??0);
  const items=history.filter(a=>a.invoice_line_id===line.id);
  const applies=items.filter(a=>a.allocation_kind==="APPLY");
  if (applies.some(a=>![a.amount_irr,a.refundable_irr,a.reversed_irr,a.refunded_irr].every(n=>Number.isSafeInteger(n)))) return null;
  let paid=0,refundable=0,pending=0;
  for(const a of applies) {
    const rev=a.reversed_irr!, refunded=a.refunded_irr!;
    if(refunded<0||rev<refunded||a.amount_irr<rev) return null;
    paid+=a.amount_irr-rev;
    const available=refundableForApply({ ...a, payment_method: a.original_payment_method ?? a.payment_method });
    refundable+=available;
    if(available>0) pending+=rev-refunded;
  }
  if (![payable,paid,refundable,pending].every(Number.isSafeInteger)||payable<0||paid<0||paid>payable) return null;
  return {payable_irr:payable,paid_irr:paid,refundable_irr:refundable,pending_irr:pending};
}

export function previewSettlement(state:SettlementState,operation:"DISCOUNT"|"REFUND",amount:number) {
  const max=operation==="DISCOUNT"?state.payable_irr:state.pending_irr>0?state.pending_irr:state.refundable_irr;
  const applied=Math.max(0,Math.min(max,amount));
  const payable=state.payable_irr-(operation==="DISCOUNT"?applied:0);
  const reverse=operation==="DISCOUNT"?Math.max(0,state.paid_irr-payable):Math.max(0,applied-state.pending_irr);
  return {max,applied,payable,reverse,outstanding:Math.max(0,payable-(state.paid_irr-reverse)),moneyOut:operation==="REFUND"?applied:reverse};
}
