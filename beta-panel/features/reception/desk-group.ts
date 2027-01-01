import { formatApiError, sortedConflictIds, type OverlapConflict } from "@/lib/client";
import { allocateFixedDiscountIrr } from "@/lib/checkout-intent";
import { postGroupAppointments } from "./desk-booking-api";
import type { CartPatientSlot } from "./multi-patient-cart";
import type { DraftServiceLine } from "./types";

export function chargeRows(lines:DraftServiceLine[]){
  return lines.flatMap(line=>[line,...(line.companions??[])]);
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
export async function bookSlot(slot:CartPatientSlot,keys:Map<string,string>){
  const pending=slot.lines.filter(l=>!l.product&&!l.appointmentId).flatMap(line=>[
    line,...(line.upcoming??[]).map(v=>({...line,...v,note:undefined,confirmVisit:false,stockPlan:undefined}))
  ]);
  if(!pending.length)return slot;
  const send=(ack?:Record<string,OverlapConflict[]>)=>{
    const intent={patientId:slot.patient.patient_profile_id,lines:pending.map(l=>({
      clientLineId:l.key,serviceId:l.serviceId,resourceIds:l.resourceIds,departmentId:l.departmentId,
      durationMinutes:l.durationMinutes,startLocal:l.localStart,course:l.course,stockPlan:consumption(l),
      note:l.note,confirmVisit:l.confirmVisit,acknowledgeOverlap:!!ack?.[l.key],
      acknowledgedConflictIds:ack?.[l.key]?sortedConflictIds(ack[l.key]):[]
    }))};
    return postGroupAppointments(intent,requestKey(keys,intent));
  };
  let result=await send();
  const name=slot.patient.first_name+" "+slot.patient.last_name;
  if(result.lineConflicts&&Object.keys(result.lineConflicts).length){
    const details=pending.filter(l=>result.lineConflicts?.[l.key]).map(l=>l.serviceName+" · "+l.localStart.replace("T"," ")).join("\n");
    if(!window.confirm(name+" · تداخل نوبت\n"+details+"\nبا وجود تداخل ثبت شود؟"))throw Error("زمان نوبت‌های "+name+" را بررسی کنید.");
    result=await send(result.lineConflicts);
  }
  if(!result.response.ok)throw Error(name+" — "+formatApiError(result.data,"ثبت نوبت ناموفق بود"));
  const ids=new Map(result.data.lines?.map(l=>[l.client_line_id,l.appointment_id]));
  if(pending.some(l=>!ids.get(l.key)))throw Error("پاسخ ثبت نوبت ناقص است. همین درخواست را تکرار کنید.");
  return {...slot,lines:slot.lines.map(l=>ids.has(l.key)?{...l,appointmentId:ids.get(l.key)}:l)};
}
