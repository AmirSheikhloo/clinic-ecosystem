"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { MoneyInput } from "@/components/forms/MoneyInput";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { apiJson } from "@/lib/api";
import { formatToman } from "@/lib/format/money";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { MONEY_OUT_APPROVAL_THRESHOLD_IRR,REFUND_REASONS,reasonRequiresExplanation } from "./finance-reasons";
import { refundableForApply } from "./receipt-allocation";

type Refundable = Parameters<typeof refundableForApply>[0] & {
  id:string;receipt_id:string;invoice_line_id:string;receipt_number?:string;
};
const methods = [{value:"CASH",label:"نقدی"},{value:"MANUAL_CARD_TRANSFER",label:"کارت‌به‌کارت دستی"}];

export function InvoiceBatchRefund({invoiceId,allocations,lines,onChanged}: {
  invoiceId:string;allocations:Refundable[];lines:{id:string;description:string}[];onChanged:()=>void;
}) {
  const [open,setOpen] = useState(false);
  const [amounts,setAmounts] = useState<Record<string,number|"">>({});
  const [method,setMethod] = useState("CASH");
  const [reason,setReason] = useState("");
  const [explanation,setExplanation] = useState("");
  const [confirmed,setConfirmed] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const idempotency = useIdempotencyKey();
  const rows = allocations.filter(row=>refundableForApply(row)>0);
  const chosen = rows.flatMap(row=>{
    const irr = amounts[row.id];
    return typeof irr==="number" && irr>0 && irr<=refundableForApply(row)
      ? [{original_receipt_id:row.receipt_id,original_allocation_id:row.id,invoice_line_id:row.invoice_line_id,amount_irr:irr}]
      : [];
  });
  const total = chosen.reduce((sum,row)=>sum+row.amount_irr,0);
  const needsConfirmation = total>=MONEY_OUT_APPROVAL_THRESHOLD_IRR;
  const valid = chosen.length>=2 && chosen.length<=40 && Number.isSafeInteger(total) && reason &&
    (!reasonRequiresExplanation(REFUND_REASONS,reason) || explanation.trim()) && (!needsConfirmation || confirmed);

  async function refund() {
    if (!valid || busy) return;
    setBusy(true);setError("");
    const body = {refund_method:method,reason_code:reason,reason_text:explanation.trim()||null,items:chosen};
    try {
      const result = await apiJson(`/api/v1/finance/invoices/${invoiceId}/refund-batch`,{
        method:"POST",body,idempotencyKey:idempotency.keyFor(body),fallbackMessage:"استرداد چند ردیف ناموفق بود",
      });
      if (!result.ok) {setError(result.message);return;}
      idempotency.reset();
      setAmounts({});setOpen(false);setReason("");setExplanation("");setConfirmed(false);
      onChanged();
    } finally {setBusy(false);}
  }

  if (rows.length<2) return null;
  return <section className="space-y-3 border-t border-[var(--ds-border)] pt-3" data-testid="invoice-batch-refund">
    <Button size="sm" variant="subtle" disabled={busy} aria-expanded={open} onClick={()=>setOpen(!open)}>استرداد چند ردیف</Button>
    {open ? <form className="space-y-3" onSubmit={event=>{event.preventDefault();void refund();}}>
      <p className="ds-hint">مبلغ‌هایی را که واقعاً برگردانده‌اید وارد کنید. همهٔ استردادها با هم ثبت می‌شوند.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {rows.map(row=>{
          const label = lines.find(line=>line.id===row.invoice_line_id)?.description ?? "ردیف صورتحساب";
          return <label key={row.id} className="grid gap-1 text-sm">
            {label} · رسید {row.receipt_number ?? row.receipt_id.slice(0,8)}
            <MoneyInput valueIrr={amounts[row.id]??""} maxIrr={refundableForApply(row)} disabled={busy}
              data-testid={`batch-refund-amount-${row.id}`}
              onValueIrrChange={value=>{setAmounts(current=>({...current,[row.id]:value}));setConfirmed(false);}} />
            <span className="ds-hint">حداکثر {formatToman(refundableForApply(row))} تومان</span>
          </label>;
        })}
        <SelectMenu label="روش استرداد گروهی" value={method} onChange={setMethod} options={methods} disabled={busy} />
        <SelectMenu label="دلیل استرداد گروهی" value={reason} onChange={setReason} disabled={busy}
          options={REFUND_REASONS.map(row=>({value:row.code,label:row.labelFa}))} />
      </div>
      <label className="grid gap-1 text-sm">توضیح استرداد گروهی
        <input className="ds-input" maxLength={500} value={explanation}
          onChange={event=>setExplanation(event.target.value)} disabled={busy} />
      </label>
      {needsConfirmation ? <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)} disabled={busy} />
        جمع مبلغ استرداد را بررسی و تأیید کردم
      </label> : null}
      {error ? <Alert>{error}</Alert> : null}
      <Button type="submit" variant="danger" loading={busy} disabled={!valid || busy}>
        ثبت استرداد گروهی · {formatToman(total)} تومان
      </Button>
    </form> : null}
  </section>;
}
