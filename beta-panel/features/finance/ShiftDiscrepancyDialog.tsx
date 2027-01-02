"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { apiJson } from "@/lib/api";
import { formatJalaliDateTime } from "@/lib/format/jalali";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";

export type ReviewStatus = "PENDING" | "REVIEWED" | "RESOLVED";

export const REVIEW_LABEL: Record<ReviewStatus, string> = {
  PENDING: "در انتظار بررسی",
  REVIEWED: "بررسی‌شده",
  RESOLVED: "پیگیری پایان یافت",
};

type Event = {
  revision: number;
  review_status: Exclude<ReviewStatus, "PENDING">;
  reviewed_at_utc: string;
  first_name: string;
  last_name: string;
  explanation: string;
  supporting_reference: string | null;
};

type Props = {
  shift: { id: string; shift_label: string; can_review: boolean };
  onClose: () => void;
  onSaved: () => void;
};

export function ShiftDiscrepancyDialog({ shift, onClose, onSaved }: Props) {
  const path = `/api/v1/finance/shifts/${shift.id}/reviews`;
  const history = useApiQuery<{ items: Event[] }>(path, "بارگذاری سوابق پیگیری ناموفق بود");
  const intent = useIdempotencyKey();
  const [explanation, setExplanation] = useState("");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const events = history.data?.items;
  const revision = events?.at(-1)?.revision ?? 0;
  const canWrite = shift.can_review && !!events && !history.error && revision < 2;
  const action = revision === 0 ? "ثبت بررسی" : "ثبت پایان پیگیری";

  async function submit() {
    if (!canWrite || !explanation.trim() || busy || history.refreshing) return;
    const body = {
      expected_revision: revision,
      status: revision === 0 ? "REVIEWED" : "RESOLVED",
      explanation: explanation.trim(),
      supporting_reference: reference.trim() || null,
    };
    setBusy(true);
    setError("");
    try {
      const result = await apiJson(path, {
        method: "POST", body, idempotencyKey: intent.keyFor(body),
        fallbackMessage: "ثبت پیگیری مغایرت ناموفق بود",
      });
      if (!result.ok) {
        setError(result.message);
        if (result.status === 409) history.reload();
        return;
      }
      intent.reset();
      setExplanation("");
      setReference("");
      history.reload();
      onSaved();
    } finally {
      setBusy(false);
    }
  }

  return <Dialog open onClose={() => { if (!busy) onClose(); }} title="پیگیری مغایرت صندوق"
    description={shift.shift_label} testId="cashier-discrepancy-dialog" footer={<>
      <Button variant="cancel" disabled={busy} onClick={onClose}>بستن</Button>
      {canWrite ? <Button loading={busy} disabled={history.refreshing || !explanation.trim()}
        onClick={() => void submit()}>{action}</Button> : null}
    </>}>
    <div className="space-y-4">
      <p className="ds-hint">ثبت پیگیری، مبالغ شیفت را تغییر نمی‌دهد.</p>
      {history.loading ? <p role="status" className="ds-hint">در حال دریافت سوابق…</p> : null}
      {history.error ? <Alert>{history.error.message} <Button size="sm" variant="ghost" onClick={history.reload}>تلاش دوباره</Button></Alert> : null}
      {events?.length === 0 ? <p className="text-sm">{REVIEW_LABEL.PENDING}</p> : null}
      {events?.length ? <ul className="divide-y divide-[var(--ds-border)]">
        {events.map(event => <li className="space-y-1 py-3" key={event.revision}>
          <div className="flex flex-wrap justify-between gap-2 text-sm">
            <strong>{REVIEW_LABEL[event.review_status]}</strong>
            <span className="ds-hint">{formatJalaliDateTime(event.reviewed_at_utc)}</span>
          </div>
          <p className="ds-hint">{event.first_name} {event.last_name}</p>
          <p className="whitespace-pre-wrap break-words text-sm">{event.explanation}</p>
          {event.supporting_reference ? <p className="ds-hint break-words">مرجع {event.supporting_reference}</p> : null}
        </li>)}
      </ul> : null}
      {canWrite ? <div className="grid gap-3">
        <label className="text-sm">توضیح
          <textarea className="ds-input mt-1 min-h-24" value={explanation} maxLength={1000} disabled={busy}
            onChange={event => setExplanation(event.target.value)} />
        </label>
        <label className="text-sm">مرجع پیگیری (اختیاری)
          <input className="ds-input mt-1" value={reference} maxLength={160} disabled={busy}
            onChange={event => setReference(event.target.value)} />
        </label>
      </div> : null}
      {error ? <Alert>{error}</Alert> : null}
    </div>
  </Dialog>;
}
