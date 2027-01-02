"use client";
import {PrintActions} from "@/features/print/PrintActions";
import {useRef,useState,useEffect} from "react";
import type {DraftServiceLine} from "./types";
import {Button} from "@/components/ui/Button";
import {SelectMenu} from "@/components/forms/SelectMenu";
import {MoneyInput} from "@/components/forms/MoneyInput";
import {ReceiptMethodEditor} from "@/features/finance/ReceiptMethodEditor";
import {useSession} from "@/components/session/SessionProvider";
import {P} from "@/lib/permissions";
import {LineSettlementForm} from "@/features/finance/LineSettlementForm";
import {readSettlementState} from "@/features/finance/line-settlement";
import {allocateOutstanding,refundableForApply} from "@/features/finance/receipt-allocation";
import {blockRepayAfterRefund,type InvoiceDetail} from "@/features/finance/FinanceView";
import {formatJalaliFromTehranYmd} from "@/lib/format/jalali";
import {formatToman} from "@/lib/format/money";
import {paymentMethodFa} from "@/lib/format/operational-status";
import {apiJson} from "@/lib/api";
import {useApiQuery} from "@/lib/use-api-query";
import {useIdempotencyKey} from "@/lib/use-idempotency";
import {methods,type Method} from "./desk-amounts";

export function PostedInvoice({id,name,lines,canPay,onClose,onNewInvoice,onUpdate}:{
  id:string;name:string;lines:DraftServiceLine[];canPay:boolean;onClose:()=>void;onNewInvoice:()=>void;onUpdate:(balance:number,paid:number)=>void;
}){
  const {can}=useSession();
  const [selected,select]=useState<string|null>(null);
  const query=useApiQuery<InvoiceDetail>("/api/v1/finance/invoices/"+id,"دریافت اطلاعات فاکتور ناموفق بود");
  const data=query.data;
  const item=data?.lines.find(l=>l.id===selected);
  const state=item&&data?readSettlementState(item,data.allocations):null;
  const sync=useRef(false);
  useEffect(()=>{
    if(sync.current&&data&&!query.refreshing&&!query.error){
      sync.current=false;
      onUpdate(data.outstanding,data.allocated_total);
    }
  },[data,query.refreshing,query.error,onUpdate]);
  const [method,choose]=useState<Method>("CASH");
  const [amount,change]=useState<number|"">("");
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const guard=useRef(false);
  const intent=useIdempotencyKey();
  const locked=busy||query.refreshing||!!query.error;
  const canReceive=canPay&&data?.id===id&&data.status==="POSTED"&&data.outstanding>0&&!blockRepayAfterRefund(data);
  async function pay(){
    if(!data||!canReceive||locked||guard.current||!amount||amount<1||amount>data.outstanding)return;
    const allocations=allocateOutstanding(amount,data.lines.filter(l=>l.line_status==="ACTIVE"),data.allocations);
    if(!allocations){setMessage("مبلغ قابل تخصیص نیست. فاکتور را دوباره باز کنید.");return;}
    guard.current=true;setBusy(true);
    try{
      const key=intent.keyFor({id,method,amount,allocations});
      const result=await apiJson("/api/v1/finance/receipts",{method:"POST",idempotencyKey:key,body:{
        invoice_id:id,amount_irr:amount,payment_method:method,allocations,idempotency_key:key
      },fallbackMessage:"نتیجه دریافت مشخص نیست. پیش از تلاش مجدد فاکتور را بررسی کنید."});
      if(!result.ok){setMessage(result.message);return;}
      intent.reset();change("");setMessage("دریافت ثبت شد");
      onUpdate(data.outstanding-amount,data.allocated_total+amount);
      query.reload();
    }catch{setMessage("وضعیت ثبت را در امور مالی بررسی کنید.");}
    finally{guard.current=false;setBusy(false);}
  }
  useEffect(()=>{
    const close=(e:KeyboardEvent)=>{if(e.key==="Escape"&&!busy&&!document.querySelector('[role="dialog"]'))onClose()};
    window.addEventListener("keydown",close);
    return ()=>window.removeEventListener("keydown",close);
  },[busy,onClose]);
  return <section className="visit-card posted-detail" data-testid="posted-invoice">
    <header className="flex flex-wrap gap-2 items-center"><h2 className="ds-section-title grow">فاکتور {name}</h2>
      {!selected&&<Button size="sm" variant="subtle" icon="plus" data-testid="new-invoice-same-patient"
        disabled={locked||!!amount||!data} onClick={onNewInvoice}>فاکتور جدید برای همین بیمار</Button>}
      <Button variant="ghost" disabled={busy} onClick={onClose}>بازگشت</Button></header>
    {data&&!query.error&&<div role="table" aria-label="ردیف‌های فاکتور ثبت‌شده">
      <div role="row" className="desk-line desk-columns">{["عنوان","تاریخ و ساعت","تخفیف","مبلغ (تومان)","عملیات"].map(h=><div role="columnheader" key={h}>{h}</div>)}</div>
      {data.lines.filter(l=>l.line_status==="ACTIVE").map(l=>{
        const draft=l.appointment_id?lines.find(r=>r.appointmentId===l.appointment_id):undefined;
        const amounts=readSettlementState(l,data.allocations);
        const editable=amounts&&((can(P.financeAdjustment)&&l.line_kind!=="PACKAGE"&&amounts.payable_irr>0&&!amounts.pending_irr)
          ||(can(P.financeRefund)&&amounts.refundable_irr>0));
        return <div role="row" key={l.id} className="desk-line">
          <div role="cell">{l.appointment_id&&can(P.appointmentsDetails)
            ? <a className="text-[var(--ds-primary)] underline underline-offset-4" href={"/appointments?view=list&from=desk&open="+encodeURIComponent(l.appointment_id)}
              aria-label={"مشاهده نوبت "+(draft?.serviceName??l.description)} target="_blank" rel="noopener">{draft?.serviceName??l.description}</a>
            : draft?.serviceName??l.description}<small>{draft?.resourceNames.join("، ")}</small></div>
          <div role="cell">{draft?.localStart&&formatJalaliFromTehranYmd(draft.localStart.slice(0,10))}<small>{draft?.localStart.slice(11,16)}</small></div>
          <div role="cell">{formatToman(l.discount_amount??0)}</div>
          <div role="cell">{formatToman(l.patient_payable_amount+(l.adjustment_delta_irr??0))}</div>
          <div role="cell">{editable?<Button size="sm" icon="editBox" variant="subtle" disabled={locked}
            onClick={()=>select(l.id)}>اصلاح مالی</Button>:"ثبت شده"}</div>
        </div>
      })}
    </div>}
    {data&&state&&item&&!query.error&&<section className="posted-adjust"><h3>{item.description}</h3>
      <LineSettlementForm key={item.id} invoiceId={id} lineId={item.id} state={state}
        initialOperation={can(P.financeRefund)&&state.refundable_irr>0?"REFUND":"DISCOUNT"}
        canDiscount={can(P.financeAdjustment)&&item.line_kind!=="PACKAGE"} canRefund={can(P.financeRefund)}
        allowPos={data.allocations.filter(a=>a.invoice_line_id===item.id&&refundableForApply(a)>0).every(a=>(a.original_payment_method??a.payment_method)==="POS")}
        disabled={locked} onBusy={setBusy} onCancel={()=>select(null)} onDone={message=>{
          select(null);setMessage(message);sync.current=true;query.reload();
        }} testPrefix="desk-settlement"/>
    </section>}
    <div className="posted-payment space-y-4">
      {query.loading&&<p>در حال دریافت فاکتور…</p>}
      {query.error&&<p role="alert">{query.error.message}</p>}
      {data&&!query.error&&<>
        <div className="visit-pay-row"><span>مبلغ فاکتور</span><b>{formatToman(data.patient_payable_total??(data.outstanding+data.allocated_total))} تومان</b></div>
        {data.allocations.filter((a,i,all)=>a.allocation_kind==="APPLY"&&all.findIndex(b=>b.receipt_id===a.receipt_id&&b.allocation_kind==="APPLY")===i).map(a=>
          <section className="posted-receipt space-y-2" key={a.receipt_id}>
            <div className="visit-pay-row"><span>{paymentMethodFa(a.payment_method)}</span>
              <b>{formatToman(data.allocations.filter(b=>b.receipt_id===a.receipt_id&&b.allocation_kind==="APPLY").reduce((s,b)=>s+b.amount_irr-(b.reversed_irr??0),0))} تومان</b></div>
            {canPay&&<ReceiptMethodEditor key={a.method_revision} receipt={a} disabled={locked} onBusy={setBusy} onChanged={()=>{setMessage("روش دریافت اصلاح شد");query.reload();}}/>}
          </section>)}
        <div className="visit-total"><span>مانده</span><b>{formatToman(data.outstanding)} تومان</b></div>
        {canReceive&&<>
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectMenu label="روش دریافت مانده" value={method} options={Object.entries(methods).map(([value,label])=>({value,label}))} onChange={m=>choose(m as Method)} disabled={locked}/>
            <label>مبلغ دریافتی (تومان)<MoneyInput valueIrr={amount} onValueIrrChange={change} disabled={locked} maxIrr={data.outstanding} data-testid="balance-payment"/></label>
          </div>
          <Button disabled={locked||!amount||amount>data.outstanding} onClick={()=>void pay()} data-testid="collect-balance">ثبت دریافت</Button>
        </>}

        {new URLSearchParams(window.location.search).get("printDiagnostics")==="1"&&<details><summary data-testid="printer-diagnostics">تست چاپ آزمایشی</summary><PrintActions invoices={[{invoiceId:id,invoiceNumber:data.invoice_number??id}]}/></details>}
      </>}
      {!!message&&<p role="status">{message}</p>}
    </div>
  </section>;
}
