import { sortedConflictIds, type OverlapConflict } from "@/lib/client";
import { allocateFixedDiscountIrr } from "@/lib/checkout-intent";
import { groupPayload } from "./desk-booking-api";
import type { CartPatientSlot } from "./multi-patient-cart";
import type { DraftServiceLine } from "./types";

export function chargeRows(lines:DraftServiceLine[]){
  return lines.flatMap(line=>{
    // Each selected visit must be bound to its own appointment, never multiply a single invoice line.
    const future=(line.upcoming??[]).slice(0,line.billAhead??0).map(visit=>{
      const ids=visit.resourceIds??line.resourceIds;
      return {...line,...visit,appointmentId:visit.appointmentId,resourceIds:ids,
        resourceNames:line.providers?.filter(p=>ids.includes(p.id)).map(p=>p.name)??[],
        companions:undefined,stockPlan:undefined,upcoming:undefined,billAhead:0,discountIrr:0};
    });
    return [line,...future,...(line.companions??[])];
  });
}

// An item sold at the desk must not also be consumed by the service recipe.
export function consumption(line:DraftServiceLine){
  const plan=line.stockPlan;
  if(!plan||!line.companions?.length)return plan;
  return {...plan,items:plan.items.filter(item=>!line.companions?.some(c=>c.product?.id===item.item_id))};
}

export function productRows(lines:DraftServiceLine[], cuts:number[]){
  const rows=new Map<string,{item_id:string;quantity:number;unit_price_irr:number;allow_shortfall:boolean;discount_amount:number}>();
  lines.forEach((line,index)=>{
    const p=line.product;
    if(!p)return;
    const row=rows.get(p.id)??{item_id:p.id,quantity:0,unit_price_irr:p.default_price_irr,allow_shortfall:false,discount_amount:0};
    row.quantity+=line.quantity??1;
    row.discount_amount+=cuts[index];
    row.allow_shortfall=p.tracked===false||row.quantity>Number(p.available);
    rows.set(p.id,row);
  });
  return [...rows.values()];
}

export type DeskNote={body:string;print_on_receipt:boolean};
type Payment={method:string;amount_irr:number};

export function distribute(slots:CartPatientSlot[],cuts:number[],payments:Payment[]){
  let start=0;
  const parts=slots.map(slot=>{
    const lines=chargeRows(slot.lines);
    const discounts=cuts.slice(start,start+lines.length);
    start+=lines.length;
    const due=lines.reduce((sum,line,i)=>sum+line.priceIrr-discounts[i],0);
    return {slot,lines,discounts,due,remaining:due,payments:[] as Payment[]};
  });
  for(const payment of payments){
    const shares=allocateFixedDiscountIrr(parts.map(p=>p.remaining),payment.amount_irr);
    shares.forEach((amount_irr,i)=>{
      if(amount_irr>0)parts[i].payments.push({method:payment.method,amount_irr});
      parts[i].remaining-=amount_irr;
    });
  }
  return parts;
}

export function requestKey(keys:Map<string,string>,request:unknown){
  const hash=JSON.stringify(request);
  const key=keys.get(hash)??crypto.randomUUID();
  keys.set(hash,key);
  return key;
}
export function slotBooking(slot:CartPatientSlot,ack:Record<string,OverlapConflict[]>){
  const pending=slot.lines.filter(l=>!l.product&&!l.appointmentId).flatMap(line=>[
    line,...(line.upcoming??[]).map(v=>({...line,...v,note:undefined,confirmVisit:false,stockPlan:undefined}))
  ]);
  if(!pending.length)return null;
  const intent={patientId:slot.patient.patient_profile_id,lines:pending.map(l=>({
    clientLineId:l.key,serviceId:l.serviceId,resourceIds:l.resourceIds,departmentId:l.departmentId,
    durationMinutes:l.durationMinutes,startLocal:l.localStart,course:l.course,stockPlan:consumption(l),
    note:l.note,confirmVisit:l.confirmVisit,acknowledgeOverlap:!!ack?.[l.key],
    acknowledgedConflictIds:ack?.[l.key]?sortedConflictIds(ack[l.key]):[]
  }))};
  return {
    request:groupPayload(intent).payload,
    invoice_keys:chargeRows(slot.lines).filter(l=>!l.product).map(l=>l.appointmentId?null:l.key),
  };
}
