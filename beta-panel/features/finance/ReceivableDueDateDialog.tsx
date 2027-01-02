"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { JalaliDateField } from "@/components/forms/jalali/JalaliDateField";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { apiJson } from "@/lib/api";
import { formatJalaliDateTime, formatJalaliFromTehranYmd } from "@/lib/format/jalali";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";

type Revision = {
  revision: number;
  due_date: string | null;
  reason: string;
  supporting_reference: string;
  recorded_at_utc: string;
  first_name: string;
  last_name: string;
};

type Props = {
  invoice: { id: string; invoice_number: string };
  canEdit: boolean;
  onClose: () => void;
  onSaved: () => void;
};

export function ReceivableDueDateDialog({ invoice, canEdit, onClose, onSaved }: Props) {
  const path = `/api/v1/finance/receivables/${invoice.id}/due-dates`;
  const history = useApiQuery<{ items: Revision[] }>(path, "بارگذاری سوابق سررسید ناموفق بود");
  const latest = history.data?.items[0];
  const [date, setDate] = useState("");
  const [remove, setRemove] = useState(false);
  const [reason, setReason] = useState("");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const intent = useIdempotencyKey();
  const editable = canEdit && !!history.data && !history.error;
  const valid = !!reason.trim() && !!reference.trim() && (remove ? !!latest?.due_date : !!date && latest?.due_date !== date);

  async function submit() {
    if (!editable || !valid || history.refreshing || busy) return;
    const body = {
      expected_revision: latest?.revision ?? 0, due_date: remove ? null : date,
      reason: reason.trim(), supporting_reference: reference.trim(),
    };
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const result = await apiJson(path, {
        method: "POST", body, idempotencyKey: intent.keyFor(body),
        fallbackMessage: "ثبت سررسید توافقی ناموفق بود",
      });
      if (!result.ok) {
        setError(result.message);
        if (result.status === 409) history.reload();
        return;
      }
      intent.reset();
      setDate("");
      setRemove(false);
      setReason("");
      setReference("");
      setSaved(true);
      history.reload();
      onSaved();
    } finally {
      setBusy(false);
    }
  }

  return <Dialog open onClose={() => { if (!busy) onClose(); }} title="سررسید توافقی"
    description={invoice.invoice_number} testId="receivable-due-date-dialog" footer={<>
      <Button variant="cancel" disabled={busy} onClick={onClose}>بستن</Button>
      {editable ? <Button loading={busy} disabled={!valid || history.refreshing} onClick={() => void submit()}>
        {remove ? "ثبت برداشتن سررسید" : "ثبت سررسید"}
      </Button> : null}
    </>}>
    <div className="space-y-4">
      {history.loading ? <p role="status" className="ds-hint">در حال دریافت سوابق…</p> : null}
      {history.error ? <Alert>{history.error.message} <Button size="sm" variant="ghost" onClick={history.reload}>تلاش دوباره</Button></Alert> : null}
      {saved ? <Alert tone="ok">تغییر سررسید ثبت شد.</Alert> : null}
      {history.data ? <p className="text-sm">سررسید فعلی {latest?.due_date ? formatJalaliFromTehranYmd(latest.due_date) : "ثبت نشده"}</p> : null}
      {editable ? <div className="space-y-3">
        {latest?.due_date ? <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={remove} onChange={event => setRemove(event.target.checked)} disabled={busy}/>
          برداشتن سررسید ثبت‌شده
        </label> : null}
        {!remove ? <JalaliDateField label="تاریخ توافقی" value={date} onChange={setDate} disabled={busy} testId="receivable-due-date" /> : null}
        <label className="block text-sm">دلیل ثبت یا اصلاح
          <textarea className="ds-input mt-1 min-h-20" value={reason} onChange={event => setReason(event.target.value)} maxLength={500} disabled={busy} />
        </label>
        <label className="block text-sm">مرجع توافق
          <input className="ds-input mt-1" value={reference} onChange={event => setReference(event.target.value)} maxLength={160} disabled={busy} />
        </label>
      </div> : null}
      {error ? <Alert>{error}</Alert> : null}
      {history.data?.items.length ? <ul className="divide-y divide-[var(--ds-border)]">
        {history.data.items.map(event => <li className="space-y-1 py-3 text-sm" key={event.revision}>
          <div className="flex flex-wrap justify-between gap-2">
            <strong>{event.due_date ? formatJalaliFromTehranYmd(event.due_date) : "سررسید برداشته شد"}</strong>
            <span className="ds-hint">{formatJalaliDateTime(event.recorded_at_utc)}</span>
          </div>
          <p className="ds-hint">{event.first_name} {event.last_name}</p>
          <p className="whitespace-pre-wrap break-words">{event.reason}</p>
          <p className="ds-hint break-words">مرجع {event.supporting_reference}</p>
        </li>)}
      </ul> : null}
    </div>
  </Dialog>;
}
