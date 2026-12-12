"use client";

import { useId, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { MoneyInput } from "@/components/forms/MoneyInput";
import { TextAreaField } from "@/components/forms/TextAreaField";
import { Button } from "@/components/ui/Button";
import { apiJson } from "@/lib/api";
import { formatJalaliDateTime } from "@/lib/format/jalali";
import { formatToman } from "@/lib/format/money";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";

type Origin = {
  id: string;
  practitioner_name: string;
  contractual_irr: string;
  remaining_irr: string;
  performed_at_utc: string;
  occurred_at_utc: string;
};

export function InvoiceShareFunding({ invoiceId }: { invoiceId: string }) {
  const path = `/api/v1/finance/invoices/${invoiceId}/share-funding`;
  const origins = useApiQuery<{ items: Origin[] }>(path, "بارگذاری تعهد سهم ناموفق بود");
  const [active, setActive] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  if (origins.error) return <Alert tone="warn" action={<Button variant="ghost" onClick={origins.reload}>بارگذاری دوباره</Button>}>
    {origins.error.message}
  </Alert>;
  if (!origins.data?.items.length && !message) return null;
  return <section className="space-y-3 border-t border-[var(--ds-border)] pt-3" data-testid="invoice-share-funding">
    <h3 className="ds-section-title">سهم تأمین‌شده توسط کلینیک</h3>
    <p className="ds-hint">این تعهد مستقل از دریافت بیمار و پرداخت سهم به درمانگر است.</p>
    {message ? <p role="status" className="ds-hint">{message}</p> : null}
    <ul className="divide-y divide-[var(--ds-border)]">
      {origins.data?.items.map(origin => <li key={origin.id} className="space-y-2 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="font-medium">{origin.practitioner_name} · ماندهٔ تعهد {formatToman(origin.remaining_irr)} تومان</p>
            <p className="ds-hint">سهم اولیه {formatToman(origin.contractual_irr)} تومان · انجام {formatJalaliDateTime(origin.performed_at_utc)} · شناسایی {formatJalaliDateTime(origin.occurred_at_utc)}</p>
          </div>
          {origin.remaining_irr !== "0" && active !== origin.id ? <Button size="sm" variant="warning" onClick={() => setActive(origin.id)}>
            برگشت تعهد سهم
          </Button> : null}
        </div>
        {active === origin.id ? <ReversalForm key={origin.id} origin={origin} path={path} onCancel={() => setActive(null)}
          onSaved={() => {setActive(null);setMessage("برگشت تعهد سهم ثبت شد.");origins.reload();}}
          onStale={() => {setActive(null);setMessage("ماندهٔ تعهد تغییر کرده است. مبلغ فعلی را بررسی کنید.");origins.reload();}} /> : null}
      </li>)}
    </ul>
  </section>;
}

function ReversalForm({origin,path,onCancel,onSaved,onStale}: {
  origin: Origin; path: string; onCancel: () => void; onSaved: () => void; onStale: () => void;
}) {
  const [amount,setAmount] = useState<number | "">("");
  const [evidence,setEvidence] = useState("");
  const [reason,setReason] = useState("");
  const [confirmed,setConfirmed] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const amountId = useId();
  const reasonId = useId();
  const idem = useIdempotencyKey();
  const remaining = Number(origin.remaining_irr);
  const supported = Number.isSafeInteger(remaining);
  const ready = supported && Number(amount)>0 && evidence.trim().length>0 && reason.trim().length>0 && confirmed;

  async function submit() {
    if (!ready || busy) return;
    setBusy(true);setError("");
    const body = {origin_id:origin.id, amount_irr:amount, expected_remaining_irr:remaining,
      evidence_reference:evidence.trim(),reason:reason.trim()};
    try {
      const result = await apiJson(path+"/reversals", {method:"POST",body,idempotencyKey:idem.keyFor(body),
        fallbackMessage:"ثبت برگشت تعهد ناموفق بود"});
      if (result.ok) onSaved();
      else if (result.error === "share_funding_stale") onStale();
      else setError(result.message);
    } finally {setBusy(false);}
  }

  return <form className="space-y-3" onSubmit={event=>{event.preventDefault();void submit();}}>
    <div className="grid gap-2 sm:grid-cols-2">
      <label htmlFor={amountId} className="block text-sm"><span className="ds-field-label">مبلغ برگشت (تومان)</span>
        <MoneyInput id={amountId} maxIrr={supported ? remaining : 0} valueIrr={amount} onValueIrrChange={setAmount} disabled={busy||!supported}/>
      </label>
      <label className="block text-sm"><span className="ds-field-label">مرجع مدرک اصلاح</span>
        <input className="ds-input" value={evidence} onChange={event=>setEvidence(event.target.value)} maxLength={200} disabled={busy}/>
      </label>
    </div>
    <label htmlFor={reasonId} className="block text-sm"><span className="ds-field-label">دلیل برگشت تعهد</span>
      <TextAreaField id={reasonId} rows={2} value={reason} onChange={event=>setReason(event.target.value)} maxLength={500} disabled={busy}/>
    </label>
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)} disabled={busy}/>
      مدرک اصلاح همین تعهد را بررسی کرده‌ام.
    </label>
    {error ? <Alert tone="danger">{error}</Alert> : null}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" variant="warning" loading={busy} disabled={!ready||busy}>ثبت برگشت تعهد</Button>
      <Button variant="cancel" disabled={busy} onClick={onCancel}>انصراف</Button>
    </div>
  </form>;
}
