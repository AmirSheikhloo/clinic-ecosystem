"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { EmptyState } from "@/components/feedback/EmptyState";
import { QueryBoundary } from "@/components/feedback/QueryBoundary";
import { useSession } from "@/components/session/SessionProvider";
import { SelectField } from "@/components/forms/SelectField";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { apiJson, buildQuery } from "@/lib/api";
import { tehranDayBoundsUtc, tehranTodayYmd } from "@/lib/client";
import { parseUuidQueryParam } from "@/lib/deep-links";
import { formatCount } from "@/lib/format/numbers";
import {
  financialStatusFa,
  invoiceLifecycleFa,
  paymentMethodFa,
} from "@/lib/format/operational-status";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import {
  ADJUSTMENT_REASONS,
  MONEY_OUT_APPROVAL_THRESHOLD_IRR,
  REFUND_REASONS,
  reasonRequiresExplanation,
} from "./finance-reasons";

type InvoiceRow = {
  id: string;
  invoice_number: string | null;
  status: string;
  patient_id: string;
  financial_status: string;
  patient_payable_total: number;
  allocated_total: number;
  outstanding: number;
};

type InvoiceList = { items: InvoiceRow[]; total?: number; limit?: number; offset?: number };

type FinanceSummary = {
  posted_invoices: number;
  draft_invoices: number;
  receipt_count: number;
  receipt_total_irr: number;
  refund_count: number;
  refund_total_irr: number;
  net_collected_irr: number;
};

type AllocationRow = {
  id: string;
  receipt_id: string;
  invoice_line_id: string;
  allocation_kind: string;
  amount_irr: number;
  payment_method: string;
  refundable_irr?: number;
};

type InvoiceDetail = {
  id: string;
  status: string;
  aggregate_version?: number;
  patient_id?: string;
  lines: Array<{
    id: string;
    description: string;
    patient_payable_amount: number;
    adjustment_delta_irr?: number;
  }>;
  allocations: Array<AllocationRow>;
  refunds?: Array<{ id: string; amount_irr: number }>;
  outstanding: number;
  allocated_total: number;
  financial_status: string;
};

/** After reverse-before-refund, balance can reopen as UNPAID — treat refund history as authoritative. */
function blockRepayAfterRefund(detail: InvoiceDetail): boolean {
  const refunded = (detail.refunds ?? []).reduce((s, r) => s + r.amount_irr, 0);
  if (refunded <= 0) {
    return (
      detail.financial_status === "FULL_REFUND" || detail.financial_status === "PARTIAL_REFUND"
    );
  }
  return detail.allocated_total <= 0 || detail.financial_status === "FULL_REFUND" || detail.financial_status === "PARTIAL_REFUND";
}

function refundableForApply(apply: AllocationRow): number {
  // Prefer authoritative server remaining; fall back only when older payloads omit it.
  if (typeof apply.refundable_irr === "number") return Math.max(0, apply.refundable_irr);
  return Math.max(0, apply.amount_irr);
}

function financeTone(fs: string): "ok" | "warn" | "danger" | "neutral" {
  if (fs === "PAID" || fs === "ZERO_PAYABLE") return "ok";
  if (fs === "PARTIAL" || fs === "PARTIAL_REFUND") return "warn";
  if (fs === "FULL_REFUND" || fs === "UNPAID") return "danger";
  return "neutral";
}

const FINANCE_STATUS_VALUES = new Set(["DRAFT", "POSTED", "VOIDED"]);

export function FinanceView() {
  const { can, status } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const patientIdFilter = parseUuidQueryParam(params.get("patient")) ?? "";
  const urlStatus = params.get("status") ?? "";
  const initialStatus = FINANCE_STATUS_VALUES.has(urlStatus) ? urlStatus : "";
  const [refresh, setRefresh] = useState(0);
  const [statusFilter, setStatusFilter] = useState(initialStatus);
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [seenUrlStatus, setSeenUrlStatus] = useState(initialStatus);
  if (seenUrlStatus !== initialStatus) {
    setSeenUrlStatus(initialStatus);
    setStatusFilter(initialStatus);
    setOffset(0);
    setSelectedId(null);
  }
  const [adjDelta, setAdjDelta] = useState(-10_000);
  const [adjLineId, setAdjLineId] = useState("");
  const [adjReason, setAdjReason] = useState(ADJUSTMENT_REASONS[0].code);
  const [adjExplain, setAdjExplain] = useState("");
  const [refundAllocId, setRefundAllocId] = useState("");
  const [refundAmount, setRefundAmount] = useState(10_000);
  const [refundReason, setRefundReason] = useState(REFUND_REASONS[0].code);
  const [refundExplain, setRefundExplain] = useState("");
  const [payAmount, setPayAmount] = useState(0);
  const [moneyOutApproved, setMoneyOutApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const allowed = can(P.financeInvoiceView);
  const today = tehranTodayYmd();
  const bounds = tehranDayBoundsUtc(today);

  // Patient deep-link must reset paging/selection so a prior page does not look empty.
  useEffect(() => {
    setOffset(0);
    setSelectedId(null);
    setAdjLineId("");
    setRefundAllocId("");
    setActionMsg(null);
    setActionError(null);
  }, [patientIdFilter]);
  const summary = useApiQuery<FinanceSummary>(
    status === "ready" && can(P.financeSummary)
      ? `/api/v1/finance/summary${buildQuery({ start_at_utc: bounds.start, end_at_utc: bounds.end })}`
      : null,
    "بارگذاری خلاصه مالی ناموفق بود",
    refresh,
  );
  const invoices = useApiQuery<InvoiceList>(
    status === "ready" && allowed
      ? `/api/v1/finance/invoices${buildQuery({
          limit: 40,
          offset,
          status: statusFilter || undefined,
          patient_id: patientIdFilter || undefined,
        })}`
      : null,
    "بارگذاری صورتحساب‌ها ناموفق بود",
    refresh,
  );
  const detail = useApiQuery<InvoiceDetail>(
    status === "ready" && allowed && selectedId ? `/api/v1/finance/invoices/${selectedId}` : null,
    "بارگذاری جزئیات صورتحساب ناموفق بود",
    refresh,
  );

  const applyAllocations = useMemo(
    () =>
      (detail.data?.allocations ?? []).filter(
        (a) => a.allocation_kind === "APPLY" && refundableForApply(a) > 0,
      ),
    [detail.data],
  );

  const selectedApply = applyAllocations.find((a) => a.id === refundAllocId) ?? applyAllocations[0] ?? null;
  const maxRefundable = selectedApply ? refundableForApply(selectedApply) : 0;

  useEffect(() => {
    if (maxRefundable <= 0) {
      setRefundAmount(0);
      return;
    }
    setRefundAmount((prev) => Math.min(Math.max(0, prev || maxRefundable), maxRefundable));
  }, [selectedId, maxRefundable]);

  useEffect(() => {
    const outstanding = detail.data?.outstanding ?? 0;
    setPayAmount(outstanding > 0 ? outstanding : 0);
    setMoneyOutApproved(false);
  }, [selectedId, detail.data?.outstanding, detail.data?.id]);

  useEffect(() => {
    if (detail.error?.status === 404) {
      setSelectedId(null);
      setActionError("صورتحساب انتخاب‌شده یافت نشد؛ فهرست را تازه کنید.");
    }
  }, [detail.error]);

  if (status === "loading") return <PageSkeleton />;
  if (!allowed && !can(P.financeSummary)) {
    return (
      <main data-testid="finance-page">
        <PageHeader title="امور مالی" description="مشاهدهٔ این بخش نیازمند مجوز مالی است." />
        <EmptyState title="دسترسی ندارید" description="مجوز امور مالی لازم است." />
      </main>
    );
  }

  async function applyAdjustment() {
    if (busy || !detail.data || !can(P.financeAdjustment) || detail.data.lines.length === 0) return;
    const lineId = adjLineId || detail.data.lines[0].id;
    if (reasonRequiresExplanation(ADJUSTMENT_REASONS, adjReason) && !adjExplain.trim()) {
      setActionError("برای دلیل «سایر» توضیح الزامی است");
      return;
    }
    if (!Number.isInteger(adjDelta) || adjDelta === 0) {
      setActionError("مبلغ تعدیل باید عدد صحیح غیرصفر باشد");
      return;
    }
    if (Math.abs(adjDelta) >= MONEY_OUT_APPROVAL_THRESHOLD_IRR && !moneyOutApproved) {
      setActionError(`مبالغ از ${formatCount(MONEY_OUT_APPROVAL_THRESHOLD_IRR)} ریال نیاز به تأیید صریح دارند`);
      return;
    }
    setBusy(true);
    setActionMsg(null);
    setActionError(null);
    const result = await apiJson("/api/v1/finance/adjustments", {
      method: "POST",
      body: {
        invoice_id: detail.data.id,
        invoice_line_id: lineId,
        adjustment_kind: adjDelta < 0 ? "POST_PAYMENT_DISCOUNT" : "CORRECTION",
        patient_delta_irr: adjDelta,
        reason_code: adjReason,
        reason_text: adjExplain.trim() || ADJUSTMENT_REASONS.find((r) => r.code === adjReason)?.labelFa || "تعدیل",
      },
      idempotencyKey: `ui-adj-${detail.data.id}-${lineId}-${adjDelta}-${adjReason}`,
      fallbackMessage: "ثبت تعدیل ناموفق بود",
    });
    setBusy(false);
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setActionMsg("تعدیل ثبت شد");
    setRefresh((v) => v + 1);
  }

  async function applyRefund() {
    if (busy || !detail.data || !can(P.financeRefund) || !selectedApply) return;
    if (reasonRequiresExplanation(REFUND_REASONS, refundReason) && !refundExplain.trim()) {
      setActionError("برای دلیل «سایر» توضیح الزامی است");
      return;
    }
    const amount = Math.min(Math.max(0, Math.trunc(refundAmount)), maxRefundable);
    if (amount <= 0) {
      setActionError("مبلغ استرداد باید مثبت و حداکثر برابر مبلغ قابل استرداد باشد");
      return;
    }
    if (amount >= MONEY_OUT_APPROVAL_THRESHOLD_IRR && !moneyOutApproved) {
      setActionError(`مبالغ از ${formatCount(MONEY_OUT_APPROVAL_THRESHOLD_IRR)} ریال نیاز به تأیید صریح دارند`);
      return;
    }
    setBusy(true);
    setActionMsg(null);
    setActionError(null);
    const refundKey = `ui-refund-${selectedApply.id}-${amount}-${refundReason}`;
    const result = await apiJson("/api/v1/finance/refunds", {
      method: "POST",
      body: {
        original_receipt_id: selectedApply.receipt_id,
        invoice_id: detail.data.id,
        invoice_line_id: selectedApply.invoice_line_id,
        original_allocation_id: selectedApply.id,
        amount_irr: amount,
        refund_method: selectedApply.payment_method === "POS" ? "POS" : "CASH",
        reason_code: refundReason,
        reason_text: refundExplain.trim() || REFUND_REASONS.find((r) => r.code === refundReason)?.labelFa || "استرداد",
        idempotency_key: refundKey,
      },
      idempotencyKey: refundKey,
      fallbackMessage: "ثبت استرداد ناموفق بود",
    });
    setBusy(false);
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setActionMsg(`استرداد ${formatCount(amount)} ریال ثبت شد`);
    setRefresh((v) => v + 1);
  }

  async function postInvoice() {
    if (busy || !detail.data || !can(P.financeInvoicePost) || detail.data.status !== "DRAFT") return;
    const version = detail.data.aggregate_version;
    if (version == null) {
      setActionError("نسخه صورتحساب در دسترس نیست؛ صفحه را تازه کنید");
      return;
    }
    setBusy(true);
    setActionMsg(null);
    setActionError(null);
    const result = await apiJson(`/api/v1/finance/invoices/${detail.data.id}/post`, {
      method: "POST",
      body: { expected_version: version },
      fallbackMessage: "ثبت نهایی صورتحساب ناموفق بود",
    });
    setBusy(false);
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setActionMsg("صورتحساب ثبت نهایی شد");
    setRefresh((v) => v + 1);
  }

  async function recordReceipt(method: "CASH" | "POS") {
    if (busy || !detail.data || !can(P.financeReceiptRecord)) return;
    if (detail.data.status !== "POSTED") {
      setActionError("دریافت فقط برای صورتحساب ثبت‌شده مجاز است");
      return;
    }
    if (blockRepayAfterRefund(detail.data)) {
      setActionError("پس از استرداد، دریافت مجدد از این صفحه مجاز نیست");
      return;
    }
    const outstanding = detail.data.outstanding;
    if (!Number.isInteger(outstanding) || outstanding <= 0) {
      setActionError("مانده‌ای برای دریافت وجود ندارد");
      return;
    }
    const amount = Math.min(Math.max(0, Math.trunc(payAmount)), outstanding);
    if (amount <= 0) {
      setActionError("مبلغ دریافت باید مثبت و حداکثر برابر مانده باشد");
      return;
    }
    // Allocate requested amount across lines in order (integer IRR, no float).
    let remaining = amount;
    const allocations: Array<{ invoice_line_id: string; amount_irr: number }> = [];
    for (const line of detail.data.lines) {
      if (remaining <= 0) break;
      const applied = detail.data.allocations
        .filter((a) => a.invoice_line_id === line.id && a.allocation_kind === "APPLY")
        .reduce((s, a) => s + a.amount_irr, 0);
      const reversed = detail.data.allocations
        .filter((a) => a.invoice_line_id === line.id && a.allocation_kind === "REVERSE")
        .reduce((s, a) => s + a.amount_irr, 0);
      const effectivePayable = line.patient_payable_amount + (line.adjustment_delta_irr ?? 0);
      const lineLeft = Math.max(0, effectivePayable - (applied - reversed));
      const take = Math.min(remaining, lineLeft);
      if (take > 0) {
        allocations.push({ invoice_line_id: line.id, amount_irr: take });
        remaining -= take;
      }
    }
    if (allocations.length === 0 || remaining !== 0) {
      setActionError("تخصیص مبلغ به ردیف‌های خدمت ممکن نیست؛ جزئیات را تازه کنید");
      return;
    }
    setBusy(true);
    setActionMsg(null);
    setActionError(null);
    const receiptKey = `ui-receipt-${detail.data.id}-${amount}-${method}`;
    const result = await apiJson("/api/v1/finance/receipts", {
      method: "POST",
      body: {
        invoice_id: detail.data.id,
        amount_irr: amount,
        payment_method: method,
        allocations,
        idempotency_key: receiptKey,
      },
      idempotencyKey: receiptKey,
      fallbackMessage: "ثبت دریافت ناموفق بود",
    });
    setBusy(false);
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setActionMsg(
      method === "CASH"
        ? `دریافت نقدی ${formatCount(amount)} ریال ثبت شد`
        : `دریافت کارتخوان ${formatCount(amount)} ریال ثبت شد`,
    );
    setRefresh((v) => v + 1);
  }


  return (
    <main className="space-y-6" data-testid="finance-page">
      <PageHeader
        title="امور مالی"
        description="صورتحساب، تخفیف پس از پرداخت، استرداد و مانده. پرداخت زنده و بیمه فعال نیست."
        actions={
          <Button variant="ghost" icon="refresh" onClick={() => setRefresh((v) => v + 1)} data-testid="finance-refresh">
            به‌روزرسانی
          </Button>
        }
      />
      {patientIdFilter ? (
        <Alert tone="info" testId="finance-patient-filter">
          نمایش صورتحساب‌های بیمار انتخاب‌شده از پرونده.{" "}
          <Link href="/finance" className="underline">
            پاک کردن فیلتر
          </Link>
        </Alert>
      ) : null}
      {summary.error ? <Alert>{summary.error.message}</Alert> : null}
      {invoices.error ? <Alert testId="finance-error">{invoices.error.message}</Alert> : null}
      {actionError ? <Alert testId="finance-action-error">{actionError}</Alert> : null}
      {actionMsg ? (
        <Alert tone="ok" testId="finance-action-msg">
          {actionMsg}
        </Alert>
      ) : null}

      {can(P.financeSummary) && summary.data && !patientIdFilter ? (
        <section className="ds-metric-grid" aria-label="خلاصه مالی امروز" data-testid="finance-summary">
          <div className="ds-card p-4">
            <p className="text-xs text-[var(--ds-text-muted)]">صورتحساب ثبت‌شده</p>
            <p className="text-xl font-semibold tabular-nums">{formatCount(summary.data.posted_invoices)}</p>
          </div>
          <div className="ds-card p-4">
            <p className="text-xs text-[var(--ds-text-muted)]">رسیدها</p>
            <p className="text-xl font-semibold tabular-nums">{formatCount(summary.data.receipt_count)}</p>
          </div>
          <div className="ds-card p-4">
            <p className="text-xs text-[var(--ds-text-muted)]">خالص دریافتی (ریال)</p>
            <p className="text-xl font-semibold tabular-nums" data-testid="finance-net">
              {formatCount(summary.data.net_collected_irr)}
            </p>
          </div>
          <div className="ds-card p-4">
            <p className="text-xs text-[var(--ds-text-muted)]">استردادها</p>
            <p className="text-xl font-semibold tabular-nums">{formatCount(summary.data.refund_count)}</p>
          </div>
        </section>
      ) : null}

      {allowed ? (
        <section aria-label="فهرست صورتحساب" data-testid="finance-invoices">
          <div className="mb-3 flex flex-wrap items-end gap-3" data-testid="finance-filters">
            <SelectField
              label="وضعیت صورتحساب"
              value={statusFilter}
              data-testid="finance-status-filter"
              onChange={(e) => {
                const next = e.target.value;
                setStatusFilter(next);
                setOffset(0);
                setSelectedId(null);
                const qs = new URLSearchParams(params.toString());
                if (next) qs.set("status", next);
                else qs.delete("status");
                const encoded = qs.toString();
                router.replace(encoded ? `/finance?${encoded}` : "/finance");
              }}
            >
              <option value="">همه</option>
              <option value="DRAFT">پیش‌نویس</option>
              <option value="POSTED">ثبت‌شده</option>
              <option value="VOIDED">باطل‌شده</option>
            </SelectField>
            <p className="text-sm text-[var(--ds-text-muted)] tabular-nums" data-testid="finance-invoice-total">
              مجموع: {formatCount(invoices.data?.total ?? invoices.data?.items.length ?? 0)}
            </p>
          </div>
          {!invoices.loading && (invoices.data?.items.length ?? 0) === 0 ? (
            <EmptyState
              title="صورتحسابی نیست"
              description={
                patientIdFilter
                  ? "برای این بیمار با فیلتر فعلی صورتحسابی یافت نشد."
                  : "هنوز صورتحسابی در پایگاه نمایشی ثبت نشده است."
              }
            />
          ) : (
            <ul className="space-y-2">
              {(invoices.data?.items ?? []).map((inv) => (
                <li
                  key={inv.id}
                  className="ds-card flex flex-wrap items-center justify-between gap-3 p-4"
                  data-testid="finance-invoice"
                >
                  <div>
                    <p className="font-medium tabular-nums">{inv.invoice_number ?? "صورتحساب بدون شماره"}</p>
                    <p className="text-xs text-[var(--ds-text-muted)]">
                      {invoiceLifecycleFa(inv.status)} · قابل پرداخت {formatCount(inv.patient_payable_total)} · پرداخت‌شده{" "}
                      {formatCount(inv.allocated_total)} · مانده {formatCount(inv.outstanding)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge tone={financeTone(inv.financial_status)}>
                      {financialStatusFa(inv.financial_status)}
                    </StatusBadge>
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setSelectedId(inv.id);
                        setAdjLineId("");
                        setRefundAllocId("");
                        setRefundAmount(0);
                        setActionError(null);
                        setActionMsg(null);
                      }}
                      data-testid="finance-open-invoice"
                    >
                      جزئیات
                    </Button>
                    <Link href={`/patients/${inv.patient_id}`} className="text-sm text-[var(--ds-accent)]">
                      پرونده بیمار
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {(invoices.data?.total ?? 0) > 40 ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                variant="ghost"
                size="sm"
                disabled={offset <= 0}
                onClick={() => {
                  setSelectedId(null);
                  setOffset((v) => Math.max(0, v - 40));
                }}
                data-testid="finance-page-prev"
              >
                قبلی
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={offset + 40 >= (invoices.data?.total ?? 0)}
                onClick={() => {
                  setSelectedId(null);
                  setOffset((v) => v + 40);
                }}
                data-testid="finance-page-next"
              >
                بعدی
              </Button>
            </div>
          ) : null}
        </section>
      ) : null}

      {selectedId ? (
        <QueryBoundary
          loading={detail.loading && !detail.data}
          error={detail.error}
          deniedWhat="مشاهدهٔ جزئیات صورتحساب"
          onRetry={detail.reload}
        >
          {detail.data ? (
        <section className="ds-card space-y-4 p-5" data-testid="finance-invoice-detail">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="ds-section-title">جزئیات صورتحساب</h2>
            <StatusBadge tone={financeTone(detail.data.financial_status)}>
              {financialStatusFa(detail.data.financial_status)}
            </StatusBadge>
          </div>
          <p className="text-sm text-[var(--ds-text-muted)]">{invoiceLifecycleFa(detail.data.status)}</p>
          <ul className="space-y-1 text-sm">
            {detail.data.lines.map((ln) => (
              <li key={ln.id} className="flex justify-between gap-2">
                <span>{ln.description}</span>
                <span className="tabular-nums">
                  {formatCount(ln.patient_payable_amount + (ln.adjustment_delta_irr ?? 0))}
                </span>
              </li>
            ))}
          </ul>
          <p className="text-sm tabular-nums">
            پرداخت‌شده {formatCount(detail.data.allocated_total)} · مانده {formatCount(detail.data.outstanding)}
          </p>


          {can(P.financeInvoicePost) && detail.data.status === "DRAFT" ? (
            <div className="border-t border-[var(--ds-border)] pt-3">
              <Button loading={busy} onClick={() => void postInvoice()} data-testid="finance-post-invoice">
                ثبت نهایی صورتحساب
              </Button>
            </div>
          ) : null}

          {can(P.financeReceiptRecord) &&
          detail.data.status === "POSTED" &&
          detail.data.outstanding > 0 &&
          !blockRepayAfterRefund(detail.data) ? (
            <div className="space-y-3 border-t border-[var(--ds-border)] pt-3">
              <label className="text-sm">
                مبلغ دریافت (ریال، حداکثر {formatCount(detail.data.outstanding)})
                <input
                  type="number"
                  className="ds-input mt-1"
                  min={1}
                  max={detail.data.outstanding}
                  value={payAmount || ""}
                  onChange={(e) =>
                    setPayAmount(
                      Math.min(
                        detail.data!.outstanding,
                        Math.max(0, Math.trunc(Number(e.target.value) || 0)),
                      ),
                    )
                  }
                  data-testid="finance-pay-amount"
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button
                  loading={busy}
                  disabled={busy || payAmount <= 0 || payAmount > detail.data.outstanding}
                  title={
                    payAmount <= 0
                      ? "مبلغ دریافت باید مثبت باشد"
                      : payAmount > detail.data.outstanding
                        ? "مبلغ دریافت از مانده بیشتر است"
                        : undefined
                  }
                  onClick={() => void recordReceipt("CASH")}
                  data-testid="finance-pay-cash"
                >
                  دریافت نقدی
                </Button>
                <Button
                  loading={busy}
                  variant="subtle"
                  disabled={busy || payAmount <= 0 || payAmount > detail.data.outstanding}
                  title={
                    payAmount <= 0
                      ? "مبلغ دریافت باید مثبت باشد"
                      : payAmount > detail.data.outstanding
                        ? "مبلغ دریافت از مانده بیشتر است"
                        : undefined
                  }
                  onClick={() => void recordReceipt("POS")}
                  data-testid="finance-pay-pos"
                >
                  دریافت کارتخوان
                </Button>
              </div>
            </div>
          ) : null}
          {detail.data.status === "POSTED" && blockRepayAfterRefund(detail.data) ? (
            <p className="ds-hint border-t border-[var(--ds-border)] pt-3" data-testid="finance-repay-blocked">
              پس از استرداد، دریافت مجدد از این صفحه غیرفعال است تا ماندهٔ استردادشده با ماندهٔ قابل وصول اشتباه نشود.
            </p>
          ) : null}
          {can(P.financeAdjustment) && detail.data.status === "POSTED" ? (
            <div className="space-y-3 border-t border-[var(--ds-border)] pt-3">
              <h3 className="text-sm font-semibold text-[var(--ds-heading)]">تعدیل مالی</h3>
              <div className="flex flex-wrap items-end gap-2">
                <SelectField
                  label="ردیف خدمت"
                  value={adjLineId || detail.data.lines[0]?.id || ""}
                  data-testid="finance-adj-line"
                  onChange={(e) => setAdjLineId(e.target.value)}
                >
                  {detail.data.lines.map((ln) => (
                    <option key={ln.id} value={ln.id}>
                      {ln.description}
                    </option>
                  ))}
                </SelectField>
                <label className="text-sm">
                  تعدیل (ریال، منفی = کاهش بدهی)
                  <input
                    type="number"
                    className="ds-input mt-1"
                    value={adjDelta}
                    onChange={(e) => setAdjDelta(Math.trunc(Number(e.target.value) || 0))}
                    data-testid="finance-adj-delta"
                  />
                </label>
                <SelectField
                  label="دلیل"
                  value={adjReason}
                  data-testid="finance-adj-reason"
                  onChange={(e) => setAdjReason(e.target.value)}
                >
                  {ADJUSTMENT_REASONS.map((r) => (
                    <option key={r.code} value={r.code}>
                      {r.labelFa}
                    </option>
                  ))}
                </SelectField>
                {reasonRequiresExplanation(ADJUSTMENT_REASONS, adjReason) ? (
                  <label className="text-sm">
                    توضیح
                    <input
                      className="ds-input mt-1"
                      value={adjExplain}
                      onChange={(e) => setAdjExplain(e.target.value)}
                      data-testid="finance-adj-explain"
                    />
                  </label>
                ) : null}
                {Math.abs(adjDelta) >= MONEY_OUT_APPROVAL_THRESHOLD_IRR ? (
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={moneyOutApproved}
                      onChange={(e) => setMoneyOutApproved(e.target.checked)}
                      data-testid="finance-money-out-approve"
                    />
                    تأیید خروج وجه بالای آستانهٔ تصویب
                  </label>
                ) : null}
                <Button
                  loading={busy}
                  disabled={
                    busy ||
                    adjDelta === 0 ||
                    (reasonRequiresExplanation(ADJUSTMENT_REASONS, adjReason) && !adjExplain.trim()) ||
                    (Math.abs(adjDelta) >= MONEY_OUT_APPROVAL_THRESHOLD_IRR && !moneyOutApproved)
                  }
                  title={
                    adjDelta === 0
                      ? "مبلغ تعدیل نمی‌تواند صفر باشد"
                      : reasonRequiresExplanation(ADJUSTMENT_REASONS, adjReason) && !adjExplain.trim()
                        ? "برای این دلیل، توضیح الزامی است"
                        : Math.abs(adjDelta) >= MONEY_OUT_APPROVAL_THRESHOLD_IRR && !moneyOutApproved
                          ? "تأیید صریح برای مبلغ بالای آستانه الزامی است"
                          : undefined
                  }
                  onClick={() => void applyAdjustment()}
                  data-testid="finance-adjust"
                >
                  ثبت تعدیل
                </Button>
              </div>
            </div>
          ) : null}

          {can(P.financeRefund) && applyAllocations.length > 0 ? (
            <div className="space-y-3 border-t border-[var(--ds-border)] pt-3">
              <h3 className="text-sm font-semibold text-[var(--ds-heading)]">استرداد</h3>
              <div className="flex flex-wrap items-end gap-2">
                <SelectField
                  label="تخصیص پرداخت"
                  value={selectedApply?.id ?? ""}
                  data-testid="finance-refund-alloc"
                  onChange={(e) => {
                    setRefundAllocId(e.target.value);
                    const next = applyAllocations.find((a) => a.id === e.target.value);
                    if (next && detail.data) {
                      setRefundAmount(Math.min(refundAmount, refundableForApply(next)) || 0);
                    }
                  }}
                >
                  {applyAllocations.map((a) => (
                    <option key={a.id} value={a.id}>
                      {paymentMethodFa(a.payment_method)} · قابل استرداد {formatCount(refundableForApply(a))} ریال
                    </option>
                  ))}
                </SelectField>
                <label className="text-sm">
                  مبلغ استرداد (حداکثر {formatCount(maxRefundable)})
                  <input
                    type="number"
                    className="ds-input mt-1"
                    min={0}
                    max={maxRefundable}
                    step={1}
                    value={refundAmount}
                    onChange={(e) => setRefundAmount(Math.trunc(Number(e.target.value) || 0))}
                    data-testid="finance-refund-amount"
                  />
                </label>
                <SelectField
                  label="دلیل"
                  value={refundReason}
                  data-testid="finance-refund-reason"
                  onChange={(e) => setRefundReason(e.target.value)}
                >
                  {REFUND_REASONS.map((r) => (
                    <option key={r.code} value={r.code}>
                      {r.labelFa}
                    </option>
                  ))}
                </SelectField>
                {reasonRequiresExplanation(REFUND_REASONS, refundReason) ? (
                  <label className="text-sm">
                    توضیح
                    <input
                      className="ds-input mt-1"
                      value={refundExplain}
                      onChange={(e) => setRefundExplain(e.target.value)}
                      data-testid="finance-refund-explain"
                    />
                  </label>
                ) : null}
                {refundAmount >= MONEY_OUT_APPROVAL_THRESHOLD_IRR ? (
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={moneyOutApproved}
                      onChange={(e) => setMoneyOutApproved(e.target.checked)}
                      data-testid="finance-money-out-approve"
                    />
                    تأیید خروج وجه بالای آستانهٔ تصویب
                  </label>
                ) : null}
                <Button
                  loading={busy}
                  variant="danger"
                  disabled={
                    maxRefundable <= 0 ||
                    refundAmount <= 0 ||
                    (reasonRequiresExplanation(REFUND_REASONS, refundReason) && !refundExplain.trim()) ||
                    (refundAmount >= MONEY_OUT_APPROVAL_THRESHOLD_IRR && !moneyOutApproved)
                  }
                  title={
                    maxRefundable <= 0
                      ? "مبلغ قابل استرداد صفر است"
                      : refundAmount <= 0
                        ? "مبلغ استرداد باید مثبت باشد"
                        : reasonRequiresExplanation(REFUND_REASONS, refundReason) && !refundExplain.trim()
                          ? "برای این دلیل، توضیح الزامی است"
                          : refundAmount >= MONEY_OUT_APPROVAL_THRESHOLD_IRR && !moneyOutApproved
                            ? "تأیید صریح برای مبلغ بالای آستانه الزامی است"
                            : undefined
                  }
                  onClick={() => void applyRefund()}
                  data-testid="finance-refund"
                >
                  ثبت استرداد
                </Button>
              </div>
              {maxRefundable <= 0 ? (
                <p className="text-xs text-[var(--ds-text-muted)]" data-testid="finance-refund-exhausted">
                  مبلغ قابل استرداد برای این تخصیص صفر است.
                </p>
              ) : null}
            </div>
          ) : null}
        </section>
          ) : null}
        </QueryBoundary>
      ) : null}
    </main>
  );
}
