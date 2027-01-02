"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { MoneyInput } from "@/components/forms/MoneyInput";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { apiJson,buildQuery } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { allocateOutstanding } from "./receipt-allocation";

type Source = {id:string;receipt_number:string;available_irr:string};
type Line = {
  id:string;line_status:string;description:string;
  patient_payable_amount:number;adjustment_delta_irr?:number;
};
type Allocation = {invoice_line_id:string;allocation_kind:string;amount_irr:number};

export function InvoicePatientCredit({invoiceId,lines,allocations,onChanged}: {
  invoiceId:string;lines:Line[];allocations:Allocation[];onChanged:()=>void;
}) {
  const [open,setOpen] = useState(false);
  const [receipt,setReceipt] = useState("");
  const [lineId,setLineId] = useState("");
  const [offset,setOffset] = useState(0);
  const [amount,setAmount] = useState<number|"">("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const idempotency = useIdempotencyKey();
  const path = `/api/v1/finance/invoices/${invoiceId}/credit`;
  const query = useApiQuery<{items:Source[];has_more:boolean}>(open ? path+buildQuery({offset}) : null,
    "بارگذاری اعتبار بیمار ناموفق بود");
  const available = query.data?.items.find(source=>source.id===receipt)?.available_irr;
  const payableLines = lines.filter(line=>allocateOutstanding(1,[line],allocations)!==null);
  const selectedLine = payableLines.find(line=>line.id===lineId);
  const valid = selectedLine && amount!=="" && available && BigInt(amount)<=BigInt(available) &&
    allocateOutstanding(amount,[selectedLine],allocations)!==null;

  async function apply() {
    if (!valid || busy || query.refreshing) return;
    setBusy(true);
    setError("");
    const body = {receipt_id:receipt,invoice_line_id:lineId,amount_irr:amount};
    try {
      const result = await apiJson(path,{method:"POST",body,idempotencyKey:idempotency.keyFor(body),
        fallbackMessage:"تخصیص اعتبار بیمار ناموفق بود"});
      if (!result.ok) {setError(result.message);query.reload();return;}
      idempotency.reset();
      setReceipt("");setLineId("");setAmount("");setOffset(0);
      query.reload();
      onChanged();
    } finally {setBusy(false);}
  }

  return <section className="space-y-3 border-t border-[var(--ds-border)] pt-3" data-testid="invoice-patient-credit">
    <Button size="sm" variant="subtle" aria-expanded={open} disabled={busy}
      onClick={()=>setOpen(!open)}>تخصیص اعتبار بیمار</Button>
    {open ? <>
      {query.loading || query.refreshing ? <p className="ds-hint" role="status">در حال دریافت اعتبار…</p> : null}
      {query.error || error ? <Alert>{query.error?.message ?? error}</Alert> : null}
      {query.data && !query.data.items.length ? <p className="ds-hint">رسید تأییدشده با اعتبار قابل تخصیص پیدا نشد.</p> : null}
      {query.data?.items.length ? <form className="grid gap-3 sm:grid-cols-2" onSubmit={event=>{event.preventDefault();void apply();}}>
        <SelectMenu label="رسید اعتبار" value={receipt} onChange={setReceipt} disabled={busy} testId="credit-receipt"
          options={query.data.items.map(source=>({value:source.id,
            label:`${source.receipt_number} · ${BigInt(source.available_irr).toLocaleString("en-US")} ریال`}))} />
        <SelectMenu label="ردیف صورتحساب" value={lineId} onChange={setLineId} disabled={busy} testId="credit-line"
          options={payableLines.map(line=>({value:line.id,label:line.description}))} />
        <label className="grid gap-1 text-sm">مبلغ اعتبار (تومان)
          <MoneyInput valueIrr={amount} onValueIrrChange={setAmount} disabled={busy} />
        </label>
        <Button type="submit" className="self-end justify-self-start" disabled={!valid || busy || query.refreshing}
          loading={busy}>ثبت تخصیص اعتبار</Button>
      </form> : null}
      {(query.data?.has_more || offset>0) ? <nav className="flex gap-2" aria-label="صفحه‌بندی رسید اعتبار">
        <Button size="sm" variant="ghost" disabled={busy || offset===0}
          onClick={()=>{setOffset(offset-25);setReceipt("");}}>صفحهٔ قبل</Button>
        <Button size="sm" variant="ghost" disabled={busy || !query.data?.has_more}
          onClick={()=>{setOffset(offset+25);setReceipt("");}}>صفحهٔ بعد</Button>
      </nav> : null}
    </> : null}
  </section>;
}
