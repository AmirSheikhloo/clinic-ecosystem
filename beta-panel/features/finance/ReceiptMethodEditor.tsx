"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { SelectField } from "@/components/forms/SelectField";
import { Alert } from "@/components/feedback/Alert";
import { apiJson } from "@/lib/api";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { paymentMethodFa } from "@/lib/format/operational-status";
import { STAFF_PAYMENT_METHODS, type StaffPaymentMethod } from "./receipt-allocation";

type Receipt = {
  receipt_id: string;
  payment_method: string;
  original_payment_method?: string;
  method_revision?: number;
  method_correction_enabled?: boolean;
};

export function ReceiptMethodEditor({receipt,disabled,onBusy,onChanged}: {
  receipt:Receipt; disabled:boolean; onBusy:(busy:boolean)=>void; onChanged:()=>void;
}) {
  const [open,setOpen]=useState(false);
  const [method,setMethod]=useState<StaffPaymentMethod | "">("");
  const [reason,setReason]=useState("");
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const intent=useIdempotencyKey();
  if (!receipt.method_correction_enabled || receipt.method_revision === undefined) return null;
  async function submit() {
    if (disabled || saving || !method || method===receipt.payment_method || !reason.trim() || receipt.method_revision===undefined) return;
    setSaving(true);onBusy(true);setError(null);
    const body={payment_method:method,expected_revision:receipt.method_revision,reason:reason.trim()};
    try {
      const result=await apiJson(`/api/v1/finance/receipts/${receipt.receipt_id}/correct-method`,{method:"POST",body,idempotencyKey:intent.keyFor(body),fallbackMessage:"اصلاح روش دریافت ناموفق بود"});
      if (!result.ok) {setError(result.message);return;}
      intent.reset();setOpen(false);setReason("");setMethod("");onChanged();
    } finally {setSaving(false);onBusy(false);}
  }
  return <div className="w-full space-y-2" data-testid="receipt-method-editor">
    {receipt.method_revision > 0 ? <p className="ds-hint">روش اولیه: {paymentMethodFa(receipt.original_payment_method ?? "")} · اصلاح شماره {receipt.method_revision}</p> : null}
    {!open ? <Button variant="subtle" size="sm" disabled={disabled} onClick={()=>{setOpen(true);setError(null);}} data-testid="receipt-method-edit">اصلاح روش دریافت</Button> :
      <div className="space-y-2 rounded-lg border border-[var(--ds-border)] p-3">
        <p className="ds-hint">روش کل رسید اصلاح می‌شود؛ مبلغ و تخصیص‌ها ثابت می‌مانند.</p>
        <SelectField label="روش صحیح دریافت" value={method} disabled={disabled} onChange={(e)=>setMethod(e.target.value as StaffPaymentMethod | "")} data-testid="receipt-method-target">
          <option value="">انتخاب کنید</option>{STAFF_PAYMENT_METHODS.filter(m=>m!==receipt.payment_method).map(m=><option key={m} value={m}>{paymentMethodFa(m)}</option>)}
        </SelectField>
        <label className="block text-sm">دلیل اصلاح<input className="ds-input mt-1" maxLength={500} value={reason} disabled={disabled} onChange={(e)=>setReason(e.target.value)} data-testid="receipt-method-reason"/></label>
        {error ? <Alert testId="receipt-method-error">{error}</Alert> : null}
        <div className="flex flex-wrap gap-2"><Button variant="primary" loading={saving} disabled={disabled || !method || !reason.trim()} onClick={()=>void submit()} data-testid="receipt-method-submit">ثبت اصلاح</Button><Button variant="ghost" disabled={disabled} onClick={()=>{setOpen(false);setError(null);setMethod("");setReason("");}}>انصراف</Button></div>
      </div>}
  </div>;
}
