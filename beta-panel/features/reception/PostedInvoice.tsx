"use client";
import {useRef,useState} from "react";
import {Dialog} from "@/components/ui/Dialog";
import {Button} from "@/components/ui/Button";
import {SelectMenu} from "@/components/forms/SelectMenu";
import {MoneyInput} from "@/components/forms/MoneyInput";
import {ReceiptMethodEditor} from "@/features/finance/ReceiptMethodEditor";
import {allocateOutstanding} from "@/features/finance/receipt-allocation";
import {blockRepayAfterRefund,type InvoiceDetail} from "@/features/finance/FinanceView";
import {PrintActions} from "@/features/print/PrintActions";
import {formatToman} from "@/lib/format/money";
import {paymentMethodFa} from "@/lib/format/operational-status";
import {apiJson} from "@/lib/api";
import {useApiQuery} from "@/lib/use-api-query";
import {useIdempotencyKey} from "@/lib/use-idempotency";
import {methods,type Method} from "./desk-amounts";

export function PostedInvoice({id,number,canPay,onClose,onUpdate}:{
  id:string;number:string;canPay:boolean;onClose:()=>void;onUpdate:(balance:number,paid:number)=>void;
}){
  const query=useApiQuery<InvoiceDetail>("/api/v1/finance/invoices/"+id,"دریافت اطلاعات فاکتور ناموفق بود");
  const data=query.data;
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
  return <Dialog open title="نحوه پرداخت فاکتور ثبت‌شده" testId="posted-invoice" onClose={()=>{if(!busy)onClose();}} size="md">
    <div className="space-y-4">
      {query.loading&&<p>در حال دریافت فاکتور…</p>}
      {query.error&&<p role="alert">{query.error.message}</p>}
      {data&&!query.error&&<>
        <div className="visit-pay-row"><span>مبلغ فاکتور</span><b>{formatToman(data.patient_payable_total??(data.outstanding+data.allocated_total))} تومان</b></div>
        {data.allocations.filter((a,i,all)=>a.allocation_kind==="APPLY"&&all.findIndex(b=>b.receipt_id===a.receipt_id&&b.allocation_kind==="APPLY")===i).map(a=>
          <section className="space-y-2" key={a.receipt_id}>
            <div className="visit-pay-row"><span>{paymentMethodFa(a.payment_method)}</span>
              <b>{formatToman(data.allocations.filter(b=>b.receipt_id===a.receipt_id&&b.allocation_kind==="APPLY").reduce((s,b)=>s+b.amount_irr,0))} تومان</b></div>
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
        <p className="ds-hint">برای اصلاح مبلغ ثبت‌شده یا استرداد، از امور مالی اقدام کنید.</p>
        <details><summary className="ds-hint cursor-pointer" data-testid="printer-diagnostics">سوابق چاپ شبیه‌سازی‌شده در محیط آزمایشی</summary>
          <PrintActions invoices={[{invoiceId:id,invoiceNumber:number}]}/>
        </details>
      </>}
      {!!message&&<p role="status">{message}</p>}
    </div>
  </Dialog>;
}
