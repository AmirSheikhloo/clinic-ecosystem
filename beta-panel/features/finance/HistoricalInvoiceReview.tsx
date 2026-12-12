"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { Alert } from "@/components/feedback/Alert";
import { QueryBoundary } from "@/components/feedback/QueryBoundary";
import { MoneyInput } from "@/components/forms/MoneyInput";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { TextAreaField } from "@/components/forms/TextAreaField";
import { TextField } from "@/components/forms/TextField";
import { JalaliDateField } from "@/components/forms/jalali/JalaliDateField";
import { useSession } from "@/components/session/SessionProvider";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { apiJson, buildQuery } from "@/lib/api";
import { formatJalaliDateTime } from "@/lib/format/jalali";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { continueWorkspace, startWorkspaceReturn, workspaceReturnHref } from "@/lib/workspace-return";

export const HISTORICAL_SOURCE_LABELS: Record<string, string> = {
  SIGNED_QUOTE: "پیشنهاد قیمت امضاشده",
  ORIGINAL_CHECKOUT: "سند اصلی پذیرش مالی",
  DOCUMENTED_AGREEMENT: "توافق ثبت‌شده در زمان خدمت",
};

export type EvidenceReview = {
  service_id: string; service_name: string; patient_name: string; scheduled_at: string; latest_agreement_date: string;
};

export function HistoricalInvoiceReview({ appointmentId, patientId }: { appointmentId: string; patientId: string }) {
  const router = useRouter();
  const { can, me, status } = useSession();
  const returnHref = workspaceReturnHref(me?.account_id);
  const intent = useIdempotencyKey();
  const amountId = useId();
  const [source, setSource] = useState("");
  const [reference, setReference] = useState("");
  const [document, setDocument] = useState<File | null>(null);
  const [date, setDate] = useState("");
  const [amount, setAmount] = useState<number | "">("");
  const [reason, setReason] = useState("");
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const permitted = status === "ready" && can(P.financeAdjustment) && can(P.financeInvoiceView)
    && can(P.financeInvoiceDraft) && can(P.appointmentsDetails);
  const path = `/api/v1/finance/appointments/${appointmentId}`;
  const quote = useApiQuery<{ evidence_review?: EvidenceReview }>(
    permitted ? `${path}/draft-quote${buildQuery({ patient_id: patientId })}` : null,
    "بررسی مجوز و وضعیت نوبت ناموفق بود",
  );
  const evidence = quote.data?.evidence_review;
  const valid = Boolean(source && reference.trim() && date && amount !== "" && reason.trim() && checked && document?.size);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!document || !valid || !evidence || busy || !permitted) return;
    setBusy(true);
    setError("");
    try {
      const hash = await crypto.subtle.digest("SHA-256", await document.arrayBuffer());
      const body = {
        patient_id: patientId, service_id: evidence.service_id, source_kind: source, source_reference: reference.trim(),
        source_sha256: Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join(""),
        agreed_date_tehran: date, agreed_amount_irr: amount, reason: reason.trim(), verified_document: true,
      };
      const result = await apiJson<{ id: string }>(path + "/evidence-draft", {
        method: "POST", body, idempotencyKey: intent.keyFor(body),
        fallbackMessage: "ایجاد پیش‌نویس از سند ناموفق بود. وضعیت نوبت و اطلاعات سند را بررسی کنید.",
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      intent.reset();
      const invoiceHref = `/finance?invoice=${result.data.id}`;
      continueWorkspace(me?.account_id, patientId, invoiceHref, result.data.id);
      router.replace(invoiceHref);
    } catch {
      setError("خواندن سند ناموفق بود. فایل را دوباره انتخاب کنید.");
    } finally {
      setBusy(false);
    }
  }

  return <main className="space-y-4" data-testid="historical-charge-review">
      <PageHeader title="بازسازی صورتحساب نوبت گذشته" description={evidence
        ? `${evidence.patient_name} · ${evidence.service_name} · ${formatJalaliDateTime(evidence.scheduled_at)}`
        : undefined} actions={<Link href={returnHref ?? "/finance"} scroll={false}
      onClick={()=>startWorkspaceReturn(me?.account_id)}
      className="ds-btn ds-btn-navigation ds-btn-sm">{returnHref ? "بازگشت به نمای قبلی" : "امور مالی"}</Link>} />
    <QueryBoundary loading={status !== "ready" || quote.loading} error={quote.error} onRetry={quote.reload}>
      {!evidence ? <Alert tone="warn">بازسازی صورتحساب از این مسیر برای نوبت و محدودهٔ دسترسی فعلی در دسترس نیست.</Alert>
        : <form className="ds-card max-w-3xl space-y-4 p-4 sm:p-5" onSubmit={submit}>
          <Alert tone="info">سند اصلی را بررسی کنید. مبلغ پیش‌نویس از توافق همان نوبت ثبت می‌شود. فقط اثر انگشت فایل و مرجع بایگانی ذخیره می‌شوند.</Alert>
          {error ? <Alert tone="danger">{error}</Alert> : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectMenu label="نوع سند" value={source} onChange={setSource} disabled={busy}
              options={Object.entries(HISTORICAL_SOURCE_LABELS).map(([value, label]) => ({ value, label }))} />
            <TextField label="مرجع بایگانی سند" value={reference} onChange={event => setReference(event.target.value)} maxLength={160} required disabled={busy} />
            <JalaliDateField label="تاریخ توافق" value={date} onChange={setDate} max={evidence.latest_agreement_date}
              testId="historical-charge-date" required disabled={busy} />
            <label className="block space-y-1 text-sm" htmlFor={amountId}>
              <span className="ds-field-label">مبلغ توافق‌شده (تومان)</span>
              <MoneyInput id={amountId} valueIrr={amount} onValueIrrChange={setAmount} required disabled={busy} />
            </label>
          </div>
          <TextField label="فایل سند بررسی‌شده" type="file" onChange={event => setDocument(event.target.files?.[0] ?? null)} required disabled={busy} />
          <TextAreaField label="دلیل بازسازی صورتحساب" value={reason} onChange={event => setReason(event.target.value)}
            maxLength={500} required disabled={busy} />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} disabled={busy} />
            بیمار، نوبت، خدمت، مبلغ و تاریخ توافق را با سند اصلی تطبیق دادم.
          </label>
          <Button type="submit" disabled={busy || !valid} loading={busy}>ایجاد پیش‌نویس با مبلغ توافق‌شده</Button>
        </form>}
    </QueryBoundary>
  </main>;
}
