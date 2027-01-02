"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { formatJalaliDateTime } from "@/lib/format/jalali";
import { Alert } from "@/components/feedback/Alert";
import { EmptyState } from "@/components/feedback/EmptyState";
import { Button } from "@/components/ui/Button";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { apiJson, buildQuery } from "@/lib/api";
import { financialStatusFa, invoiceLifecycleFa } from "@/lib/format/operational-status";
import { formatCount } from "@/lib/format/numbers";
import { formatToman } from "@/lib/format/money";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { useSession } from "@/components/session/SessionProvider";

type Note = { id: string; body: string; pinned: boolean; created_at_utc: string };
type Tag = { id: string; tag_code: string; tag_name: string };
type Balance = {
  outstanding_irr: number;
  allocated_irr: number;
  patient_credit_irr: number;
  posted_invoices: number;
};
type InvoiceList = {
  items: Array<{
    id: string;
    invoice_number: string | null;
    status: string;
    financial_status: string;
    outstanding: number;
    patient_payable_total: number;
  }>;
};

export function PatientDossierOps({ patientId }: { patientId: string }) {
  const { can } = useSession();
  const [refresh, setRefresh] = useState(0);
  const [noteBody, setNoteBody] = useState("");
  const [tagCode, setTagCode] = useState("ALERT");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mutationLock = useRef(false);
  const [success, setSuccess] = useState<string | null>(null);
  const [retract, setRetract] = useState<Note | null>(null);
  const [retractReason, setRetractReason] = useState("");
  const [expandedInvoice, setExpandedInvoice] = useState<string | null>(null);

  const notes = useApiQuery<{ items: Note[] }>(
    can(P.patientsViewProfile) ? `/api/v1/patients/${patientId}/notes` : null,
    "بارگذاری یادداشت‌ها ناموفق بود",
    refresh,
  );
  const tags = useApiQuery<{ items: Tag[] }>(
    can(P.patientsViewProfile) ? `/api/v1/patients/${patientId}/tags` : null,
    "بارگذاری برچسب‌ها ناموفق بود",
    refresh,
  );
  const balance = useApiQuery<Balance>(
    can(P.financeInvoiceView) ? `/api/v1/finance/patients/${patientId}/balance` : null,
    "بارگذاری مانده مالی ناموفق بود",
    refresh,
  );
  const invoices = useApiQuery<InvoiceList>(
    can(P.financeInvoiceView)
      ? `/api/v1/finance/invoices${buildQuery({ patient_id: patientId, status: "POSTED", limit: 20 })}`
      : null,
    "بارگذاری صورتحساب‌ها ناموفق بود",
    refresh,
  );

  async function addNote() {
    if (!noteBody.trim() || noteBody.trim().length > 2000 || !can(P.patientsUpdate) || mutationLock.current || busy) return;
    mutationLock.current = true;
    setBusy(true);
    setError(null);
    setSuccess(null);
    const result = await apiJson(`/api/v1/patients/${patientId}/notes`, {
      method: "POST",
      body: { body: noteBody.trim() },
    });
    mutationLock.current = false;
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setNoteBody("");
    setSuccess("یادداشت ثبت شد.");
    setRefresh((v) => v + 1);
  }

  async function noteAction(noteId: string, action_kind: "PIN" | "UNPIN" | "RETRACT", reason?: string) {
    if (!can(P.patientsUpdate) || mutationLock.current || busy || (action_kind === "RETRACT" && !reason?.trim())) return;
    mutationLock.current = true;
    setBusy(true);
    setError(null);
    setSuccess(null);
    const result = await apiJson(`/api/v1/patients/${patientId}/notes/${noteId}/actions`, {
      method: "POST",
      body: { action_kind, reason: reason?.trim() || (action_kind === "PIN" ? "operator_pin" : "operator_unpin") },
    });
    mutationLock.current = false;
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    if (action_kind === "RETRACT") { setRetract(null); setRetractReason(""); }
    setSuccess("وضعیت یادداشت تغییر کرد.");
    setRefresh((v) => v + 1);
  }

  async function addTag() {
    if (!tagCode.trim() || tagCode.trim().length > 64 || !can(P.patientsUpdate) || mutationLock.current || busy) return;
    mutationLock.current = true;
    setBusy(true);
    setError(null);
    setSuccess(null);
    const result = await apiJson(`/api/v1/patients/${patientId}/tags`, {
      method: "POST",
      body: {
        tag_code: tagCode.trim(),
        tag_name: tagCode.trim() === "ALERT" ? "هشدار عملیاتی" : tagCode.trim(),
      },
    });
    mutationLock.current = false;
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setRefresh((v) => v + 1);
  }

  async function removeTag(assignmentId: string) {
    if (!can(P.patientsUpdate) || mutationLock.current || busy) return;
    mutationLock.current = true;
    setBusy(true);
    setError(null);
    setSuccess(null);
    const result = await apiJson(`/api/v1/patients/${patientId}/tags/${assignmentId}?reason=ui_remove`, {
      method: "DELETE",
    });
    mutationLock.current = false;
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setRefresh((v) => v + 1);
  }

  return (
    <section className="space-y-6" data-testid="patient-dossier-ops">
      {error ? <Alert tone="danger" testId="dossier-action-error">{error}</Alert> : null}
      {success ? <Alert tone="ok" testId="dossier-action-success">{success}</Alert> : null}

      {can(P.financeInvoiceView) ? (
        <div className="ds-card space-y-3 p-4" data-testid="patient-finance">
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="ds-section-title">وضعیت مالی</h3><Link href={`/finance?patient=${patientId}`} className="ds-btn ds-btn-sm ds-btn-navigation">همه صورتحساب‌ها</Link></div>
          {balance.error ? <Alert>{balance.error.message}</Alert> : null}
          {invoices.error ? <><Alert>{invoices.error.message}</Alert><Button variant="ghost" onClick={invoices.reload}>تلاش دوباره</Button></> : null}
          {balance.loading || invoices.loading || invoices.refreshing ? <p className="ds-hint" role="status">در حال دریافت اطلاعات مالی…</p> : null}
          {balance.data ? (
            <p className="text-sm tabular-nums">
              مانده {formatToman(balance.data.outstanding_irr)} · پرداخت‌شده {formatToman(balance.data.allocated_irr)} · اعتبار{" "}
              {formatToman(balance.data.patient_credit_irr)} تومان · {formatCount(balance.data.posted_invoices)} صورتحساب
            </p>
          ) : null}
          {!invoices.loading && !invoices.refreshing && !invoices.error && invoices.data && invoices.data.items.length === 0 ? (
            <EmptyState title="صورتحسابی نیست" description="برای این بیمار هنوز صورتحساب ثبت‌شده‌ای وجود ندارد." />
          ) : null}
          <p className="ds-hint">حداکثر 20 صورتحساب ثبت‌شده؛ فهرست کامل در امور مالی.</p>
          <ul className="space-y-2" data-testid="patient-invoice-list">
            {(invoices.data?.items ?? []).map((inv) => {
              const open = expandedInvoice === inv.id;
              return (
                <li key={inv.id} className="rounded border border-[var(--ds-border)] text-sm">
                  <button
                    type="button"
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-start"
                    data-testid="patient-invoice-toggle"
                    aria-expanded={open}
                    onClick={() => setExpandedInvoice(open ? null : inv.id)}
                  >
                    <span className="tabular-nums">
                      {inv.invoice_number ?? "بدون شماره"}
                      <span className="ms-2 text-xs text-[var(--ds-text-muted)]">
                        {invoiceLifecycleFa(inv.status)}
                      </span>
                    </span>
                    <StatusBadge tone={inv.outstanding === 0 ? "ok" : "warn"}>
                      {financialStatusFa(inv.financial_status)}
                    </StatusBadge>
                  </button>
                  {open ? (
                    <div
                      className="space-y-2 border-t border-[var(--ds-border)] px-3 py-2"
                      data-testid="patient-invoice-detail"
                    >
                      <p className="tabular-nums text-[var(--ds-text-muted)]">
                        قابل پرداخت {formatToman(inv.patient_payable_total)} · مانده {formatToman(inv.outstanding)} تومان
                      </p>
                      <Button
                        variant="ghost"
                        loading={busy}
                        data-testid="patient-invoice-print"
                        onClick={() => {
                          void (async () => {
                            setBusy(true);
                            setError(null);
                            const result = await apiJson(
                              `/api/v1/finance/invoices/${inv.id}/print-snapshot`,
                              { method: "GET" },
                            );
                            setBusy(false);
                            if (!result.ok) {
                              setError(result.message);
                              return;
                            }
                            const blob = new Blob([JSON.stringify(result.data, null, 2)], {
                              type: "application/json",
                            });
                            const url = URL.createObjectURL(blob);
                            window.open(url, "_blank", "noopener,noreferrer");
                            window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
                          })();
                        }}
                      >
                        خروجی فنی JSON
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <div className="ds-card space-y-3 p-4" data-testid="patient-notes">
        <h3 className="ds-section-title">یادداشت‌های عملیاتی</h3>
        {notes.error ? <><Alert>{notes.error.message}</Alert><Button variant="ghost" onClick={notes.reload}>تلاش دوباره</Button></> : null}
        {notes.loading || notes.refreshing ? <p className="ds-hint" role="status">در حال دریافت یادداشت‌ها…</p> : null}
        {notes.data && !notes.error && notes.data.items.length === 0 ? <p className="ds-hint">یادداشتی ثبت نشده است.</p> : null}
        <ul className="space-y-2 text-sm">
          {(notes.data?.items ?? []).slice().sort((a,b) => Number(b.pinned)-Number(a.pinned)).map((n) => (
            <li key={n.id} className="rounded border border-[var(--ds-border)] px-3 py-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  {n.pinned ? <StatusBadge tone="info">سنجاق</StatusBadge> : null}
                  <p className="whitespace-pre-wrap break-words leading-7">{n.body}</p>
                  <p className="ds-hint tabular-nums">{formatJalaliDateTime(n.created_at_utc)}</p>
                </div>
                {can(P.patientsUpdate) ? (
                  <div className="flex gap-1">
                    <Button
                      variant="ghost"
                      loading={busy}
                      onClick={() => void noteAction(n.id, n.pinned ? "UNPIN" : "PIN")}
                      data-testid="note-pin"
                    >
                      {n.pinned ? "برداشتن سنجاق" : "سنجاق"}
                    </Button>
                    <Button
                      variant="ghost"
                      loading={busy}
                      onClick={() => {setRetract(n);setRetractReason("");}}
                      data-testid="note-retract"
                    >
                      جمع‌آوری
                    </Button>
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
        {can(P.patientsUpdate) ? (
          <div className="space-y-2">
            <textarea
              aria-label="یادداشت جدید"
              rows={3}
              maxLength={2000}
              disabled={busy}
              className="ds-input min-h-20 resize-y"
              value={noteBody}
              onChange={(e) => setNoteBody(e.target.value)}
              placeholder="یادداشت جدید"
              data-testid="note-body"
            />
            <div className="flex justify-between items-center"><span className="ds-hint tabular-nums">{noteBody.length}/2000</span><Button loading={busy} disabled={!noteBody.trim()} onClick={() => void addNote()} data-testid="note-add">ثبت یادداشت</Button></div>
          </div>
        ) : null}
      </div>

      <div className="ds-card space-y-3 p-4" data-testid="patient-tags">
        <h3 className="ds-section-title">برچسب‌ها و هشدارها</h3>
        {tags.error ? <><Alert>{tags.error.message}</Alert><Button variant="ghost" onClick={tags.reload}>تلاش دوباره</Button></> : null}
        {tags.loading || tags.refreshing ? <p className="ds-hint" role="status">در حال دریافت برچسب‌ها…</p> : null}
        {tags.data && !tags.error && tags.data.items.length === 0 ? <p className="ds-hint">برچسب فعالی وجود ندارد.</p> : null}
        <div className="flex flex-wrap gap-2">
          {(tags.data?.items ?? []).map((t) => (
            <span key={t.id} className="inline-flex items-center gap-1">
              <StatusBadge tone={t.tag_code === "ALERT" ? "danger" : "info"}>{t.tag_name}</StatusBadge>
              {can(P.patientsUpdate) ? (
                <button
                  type="button"
                  className="text-xs text-[var(--ds-danger)]"
                  disabled={busy}
                  onClick={() => void removeTag(t.id)}
                  data-testid="tag-remove"
                >
                  حذف
                </button>
              ) : null}
            </span>
          ))}
        </div>
        {can(P.patientsUpdate) ? (
          <div className="flex gap-2">
            <input
              className="ds-input flex-1"
              aria-label="کد برچسب"
              maxLength={64}
              disabled={busy}
              value={tagCode}
              onChange={(e) => setTagCode(e.target.value)}
              data-testid="tag-code"
            />
            <Button loading={busy} disabled={!tagCode.trim()} onClick={() => void addTag()} data-testid="tag-add">
              افزودن برچسب
            </Button>
          </div>
        ) : null}
      </div>
      <ConfirmDialog open={retract !== null} title="جمع‌آوری یادداشت" confirmLabel="تأیید جمع‌آوری" tone="danger" busy={busy} confirmDisabled={!retractReason.trim()} onCancel={() => { if (!busy) {setRetract(null);setRetractReason("");} }} onConfirm={() => { if (retract && retractReason.trim()) void noteAction(retract.id,"RETRACT",retractReason); }} testId="dossier-note-retract">
        <p>یادداشت از نمایش فعال برداشته می‌شود؛ سابقه آن حذف نمی‌شود.</p>
        <label className="block">دلیل جمع‌آوری (الزامی)<textarea className="ds-input mt-1" rows={2} maxLength={200} disabled={busy} value={retractReason} onChange={e => setRetractReason(e.target.value)} data-testid="dossier-note-retract-reason" /></label>
        {!retractReason.trim() ? <p className="ds-hint">دلیل را وارد کنید تا عملیات ثبت شود.</p> : null}
        {error ? <Alert>{error}</Alert> : null}
      </ConfirmDialog>
    </section>
  );
}
