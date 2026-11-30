"use client";

import { useState } from "react";
import Link from "next/link";
import { Alert } from "@/components/feedback/Alert";
import { QueryBoundary } from "@/components/feedback/QueryBoundary";
import { SelectField } from "@/components/forms/SelectField";
import { TextAreaField } from "@/components/forms/TextAreaField";
import { useSession } from "@/components/session/SessionProvider";
import { useToast } from "@/components/feedback/Toast";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { Icon } from "@/components/ui/Icon";
import { financeTone, financeStatusIcon } from "@/lib/format/finance-presentation";
import { apiJson, buildQuery } from "@/lib/api";
import { formatCount } from "@/lib/format/numbers";
import { formatTehran } from "@/lib/client";
import {
  financialStatusFa,
  invoiceLifecycleFa,
  paymentMethodFa,
} from "@/lib/format/operational-status";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { appointmentLineFinanceStatus } from "./appointment-line-finance";
import { refundableForApply, refundMethods, defaultRefundMethod, type StaffPaymentMethod } from "./receipt-allocation";
import { ReceiptMethodEditor } from "./ReceiptMethodEditor";
import {
  ADJUSTMENT_REASONS,
  DISCOUNT_REASONS,
  MONEY_OUT_APPROVAL_THRESHOLD_IRR,
  REFUND_REASONS,
  reasonRequiresExplanation,
} from "./finance-reasons";

export type FinanceDrawerTarget = {
  appointmentId: string;
  patientId: string;
  patientName: string;
  serviceName?: string;
  /** Dashboard read projection, not evidence for a new receipt or refund. */
  financialStatusCode?: string | null;
  /** When set, open directly into a complex workflow (refund reasons stay drawer-only). */
  intent?: "view" | "refund" | "pay";
};

type FinanceOp = "discount" | "adjust" | "refund";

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

type InvoiceDetail = {
  id: string;
  invoice_number: string | null;
  status: string;
  aggregate_version?: number;
  patient_id: string;
  financial_status: string;
  patient_payable_total: number;
  allocated_total: number;
  outstanding: number;
  lines: Array<{
    line_status: string;
    id: string;
    description: string;
    patient_payable_amount: number;
    adjustment_delta_irr?: number;
    discount_amount: number;
    appointment_id: string | null;
    service_id: string | null;
    line_kind?: string;
  }>;
  allocations: Array<{
    id: string;
    receipt_id: string;
    invoice_line_id: string;
    allocation_kind: string;
    refundable_irr: number;
    amount_irr: number;
    payment_method: string;
    original_payment_method?: string;
    method_revision?: number;
    method_correction_enabled?: boolean;
    receipt_number?: string;
    occurred_at_utc?: string;
  }>;
  refunds?: Array<{ id: string; invoice_line_id: string; refund_number: string; amount_irr: number; refund_method: string; reason_code: string; occurred_at_utc: string }>;
};

type Props = {
  target: FinanceDrawerTarget | null;
  onClose: () => void;
  onChanged?: () => void;
  onOpenAppointment?: (appointmentId: string) => void;
};

/**
 * Shared left-side overlay finance drawer (FIN-03).
 * Does not mutate historical verified financial facts — only appends discounts/
 * adjustments/refunds through authorized APIs.
 */
export function AppointmentFinanceDrawer({ target, onClose, onChanged, onOpenAppointment }: Props) {
  const { can, status } = useSession();
  const toast = useToast();
  const idem = useIdempotencyKey();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [opOverride, setOpOverride] = useState<FinanceOp | null | undefined>(undefined);
  const [reasonCode, setReasonCode] = useState("");
  const [reasonText, setReasonText] = useState("");
  const [amount, setAmount] = useState(0);
  const [approved, setApproved] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [selectedLine, setSelectedLine] = useState("");
  const [selectedAllocation, setSelectedAllocation] = useState("");
  const [refundChoice, setRefundChoice] = useState<{id:string; method:StaffPaymentMethod} | null>(null);
  const targetKey = target
    ? `${target.appointmentId}:${target.patientId}:${target.intent ?? "view"}`
    : "";
  const [seenTargetKey, setSeenTargetKey] = useState(targetKey);
  if (targetKey !== seenTargetKey) {
    setSeenTargetKey(targetKey);
    setOpOverride(undefined);
    setReasonCode("");
    setReasonText("");
    setAmount(0);
    setApproved(false);
    setError(null);
    setSelectedId("");
    setSelectedLine("");
    setSelectedAllocation("");
    setRefundChoice(null);
  }
  const intentRefund = target?.intent === "refund" && can(P.financeRefund);
  const op: FinanceOp | null =
    opOverride !== undefined ? opOverride : intentRefund ? "refund" : null;

  const allowed = can(P.financeInvoiceView);
  const invoices = useApiQuery<{ items: InvoiceRow[] }>(
    status === "ready" && allowed && target
      ? `/api/v1/finance/invoices${buildQuery({ patient_id: target.patientId, appointment_id: target.appointmentId, limit: 100 })}`
      : null,
    "بارگذاری صورتحساب‌ها ناموفق بود",
    refresh,
  );
  const linked = (invoices.data?.items ?? []).filter((item) => item.patient_id === target?.patientId);
  const invoiceId = linked.find((item) => item.id === selectedId)?.id ?? linked[0]?.id;
  const detail = useApiQuery<InvoiceDetail>(
    status === "ready" && allowed && invoiceId ? `/api/v1/finance/invoices/${invoiceId}` : null,
    "بارگذاری جزئیات صورتحساب ناموفق بود",
    refresh,
  );

  const detailMatches = !!target && !!detail.data && detail.data.id === invoiceId && detail.data.patient_id === target.patientId;
  const detailReady = detailMatches && !detail.loading && !detail.refreshing && !detail.error && !invoices.refreshing;
  const appointmentLines = detailMatches
    ? detail.data?.lines.filter((line) => line.appointment_id === target?.appointmentId && line.line_status === "ACTIVE") ?? []
    : [];
  const serviceLine = appointmentLines.find((line) => line.id === selectedLine) ?? appointmentLines[0];
  const history = detail.data?.allocations.filter((item) => item.invoice_line_id === serviceLine?.id) ?? [];
  const refundHistory = detail.data?.refunds?.filter((item) => item.invoice_line_id === serviceLine?.id) ?? [];
  const refundable = history.filter((item) => refundableForApply(item) > 0);
  const apply = refundable.find((item) => item.id === selectedAllocation) ?? refundable[0];
  const refundEligible = apply ? refundableForApply(apply) : 0;
  const refundOriginalMethod = apply?.original_payment_method ?? apply?.payment_method ?? "";
  const refundMethod = refundChoice && refundChoice.id === apply?.id && refundMethods(refundOriginalMethod).includes(refundChoice.method) ? refundChoice.method : defaultRefundMethod(apply?.payment_method ?? "", refundOriginalMethod);
  const paid = Math.max(0, history.reduce((sum, item) => sum + (item.allocation_kind === "APPLY" ? item.amount_irr : item.allocation_kind === "REVERSE" ? -item.amount_irr : 0), 0));
  const payable =
    (serviceLine?.patient_payable_amount ?? 0) + (serviceLine?.adjustment_delta_irr ?? 0);
  const outstanding = Math.max(0, payable - paid);
  const refundedTotal = refundHistory.reduce((sum, item) => sum + item.amount_irr, 0);
  const paymentStatus = appointmentLineFinanceStatus({ payable, paid, refundedTotal, hasHistory: history.length > 0, refundHistoryKnown: detail.data?.refunds !== undefined });
  const blockRepayAfterRefund = refundedTotal > 0 && paid <= 0;
  const methodLabel = (method: string) => paymentMethodFa(method);

  function resetOp() {
    setOpOverride(null);
    setReasonCode("");
    setReasonText("");
    setAmount(0);
    setApproved(false);
    setError(null);
  }

  const showPay =
    detailReady &&
    !!serviceLine &&
    detail.data?.refunds !== undefined &&
    can(P.financeReceiptRecord) &&
    outstanding > 0 &&
    detail.data?.status === "POSTED" &&
    !!target &&
    !blockRepayAfterRefund;

  async function postDraftInvoice() {
    if (!detailReady || !detail.data || !serviceLine || busy || !can(P.financeInvoicePost) || detail.data.status !== "DRAFT") return;
    const version = detail.data.aggregate_version;
    if (version == null) {
      setError("نسخه صورتحساب در دسترس نیست");
      return;
    }
    setBusy(true);
    setError(null);
    const result = await apiJson(`/api/v1/finance/invoices/${detail.data.id}/post`, {
      method: "POST",
      body: { expected_version: version },
      fallbackMessage: "ثبت نهایی صورتحساب ناموفق بود",
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    toast.success("صورتحساب ثبت نهایی شد");
    setRefresh((v) => v + 1);
    onChanged?.();
  }

  async function recordPayment(method: "CASH" | "POS" | "MANUAL_CARD_TRANSFER") {
    if (!target || busy || !showPay || !detail.data || !serviceLine) return;
    setBusy(true);
    setError(null);
    const body = { invoice_id: detail.data.id, amount_irr: outstanding, payment_method: method, allocations: [{ invoice_line_id: serviceLine.id, amount_irr: outstanding }] };
    const result = await apiJson("/api/v1/finance/receipts", {
      method: "POST",
      body,
      idempotencyKey: idem.keyFor({ op: "pay", ...body }),
      fallbackMessage: "ثبت پرداخت ناموفق بود",
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    idem.reset();
    toast.success(`پرداخت ${paymentMethodFa(method)} ثبت شد`);
    setRefresh((v) => v + 1);
    onChanged?.();
  }

  async function submitOp() {
    if (!detailReady || !detail.data || !op || busy) return;
    const catalog =
      op === "discount" ? DISCOUNT_REASONS : op === "adjust" ? ADJUSTMENT_REASONS : REFUND_REASONS;
    if (!reasonCode) {
      setError("انتخاب دلیل الزامی است");
      return;
    }
    if (reasonRequiresExplanation(catalog, reasonCode) && !reasonText.trim()) {
      setError("برای «سایر» توضیح الزامی است");
      return;
    }
    if (!Number.isSafeInteger(amount) || amount === 0) {
      setError(op === "adjust" ? "تغییر مبلغ نباید صفر باشد" : "مبلغ باید بزرگ‌تر از صفر باشد");
      return;
    }
    if (op !== "adjust" && amount <= 0) {
      setError("مبلغ باید بزرگ‌تر از صفر باشد");
      return;
    }
    if (op !== "discount" && Math.abs(amount) >= MONEY_OUT_APPROVAL_THRESHOLD_IRR && !approved) {
      setError(`مبالغ از ${formatCount(MONEY_OUT_APPROVAL_THRESHOLD_IRR)} ریال نیاز به تأیید صریح دارند`);
      return;
    }
    if (!serviceLine) {
      setError("ردیف خدمت مرتبط یافت نشد");
      return;
    }
    setBusy(true);
    setError(null);

    let result;
    if (op === "discount") {
      if (!can(P.financeDiscount) || detail.data.status !== "DRAFT") {
        setBusy(false);
        setError(detail.data.status !== "DRAFT" ? "تخفیف فقط روی صورتحساب پیش‌نویس مجاز است" : "مجوز تخفیف ندارید");
        return;
      }
      result = await apiJson("/api/v1/finance/discounts", {
        method: "POST",
        body: {
          invoice_id: detail.data.id,
          invoice_line_id: serviceLine.id,
          discount_scope: "LINE",
          calculation_kind: "FIXED_IRR",
          requested_value: amount,
          reason_code: reasonCode,
        },
        idempotencyKey: idem.keyFor({ op, id: detail.data.id, line: serviceLine.id, amount, reasonCode }),
        fallbackMessage: "ثبت تخفیف ناموفق بود",
      });
    } else if (op === "adjust") {
      if (!can(P.financeAdjustment)) {
        setBusy(false);
        setError("مجوز تعدیل ندارید");
        return;
      }
      if (detail.data.status !== "POSTED") {
        setBusy(false);
        setError("تعدیل فقط روی صورتحساب ثبت‌شده مجاز است");
        return;
      }
      result = await apiJson("/api/v1/finance/adjustments", {
        method: "POST",
        body: {
          invoice_id: detail.data.id,
          invoice_line_id: serviceLine.id,
          adjustment_kind: amount < 0 ? "POST_PAYMENT_DISCOUNT" : "CORRECTION",
          patient_delta_irr: amount,
          reason_code: reasonCode,
          reason_text: reasonText.trim() || catalog.find((r) => r.code === reasonCode)?.labelFa || "",
        },
        idempotencyKey: idem.keyFor({ op, id: detail.data.id, line: serviceLine.id, amount, reasonCode }),
        fallbackMessage: "ثبت تعدیل ناموفق بود",
      });
    } else {
      if (!can(P.financeRefund)) {
        setBusy(false);
        setError("مجوز استرداد ندارید");
        return;
      }

      if (!apply) {
        setBusy(false);
        setError("تخصیص قابل استرداد وجود ندارد");
        return;
      }
      if (amount > refundEligible) {
        setBusy(false);
        setError("مبلغ از مانده قابل استرداد این رسید بیشتر است");
        return;
      }
      const refundKey = idem.keyFor({
        op,
        id: detail.data.id,
        alloc: apply.id,
        amount,
        reasonCode,
        reasonText,
        refundMethod,
      });
      result = await apiJson("/api/v1/finance/refunds", {
        method: "POST",
        body: {
          original_receipt_id: apply.receipt_id,
          invoice_id: detail.data.id,
          invoice_line_id: apply.invoice_line_id,
          original_allocation_id: apply.id,
          amount_irr: amount,
          refund_method: refundMethod,
          reason_code: reasonCode,
          reason_text: reasonText.trim() || undefined,
          idempotency_key: refundKey,
        },
        idempotencyKey: refundKey,
        fallbackMessage: "ثبت استرداد ناموفق بود",
      });
    }

    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    idem.reset();
    toast.success(op === "discount" ? "تخفیف ثبت شد" : op === "adjust" ? "تعدیل ثبت شد" : "استرداد ثبت شد");
    resetOp();
    setRefresh((v) => v + 1);
    onChanged?.();
  }

  const reasons =
    op === "discount" ? DISCOUNT_REASONS : op === "adjust" ? ADJUSTMENT_REASONS : op === "refund" ? REFUND_REASONS : [];

  return (
    <Dialog
      open={!!target}
      placement="drawer"
      size="lg"
      title="مدیریت مالی نوبت"
      closeTone="danger"
      description={
        target
          ? `بیمار: ${target.patientName}${target.serviceName ? ` — خدمت: ${target.serviceName}` : ""}`
          : undefined
      }
      onClose={() => {
        resetOp();
        onClose();
      }}
      testId="appointment-finance-drawer"
    >
      {target && onOpenAppointment && can(P.appointmentsDetails) ? (
        <Button variant="navigation" icon="list" className="mb-2 w-full" disabled={busy} onClick={() => onOpenAppointment(target.appointmentId)} data-testid="finance-drawer-open-appointment">جزئیات نوبت</Button>
      ) : null}
      {status === "loading" ? (
        <p role="status">در حال بررسی دسترسی مالی…</p>
      ) : status === "error" ? (
        <Alert tone="danger">نشست کاربری در دسترس نیست؛ دوباره وارد شوید.</Alert>
      ) : !allowed ? (
        <Alert tone="danger">مشاهدهٔ وضعیت مالی نیازمند مجوز مالی است.</Alert>
      ) : (
        <QueryBoundary loading={invoices.loading} error={invoices.error} deniedWhat="مشاهدهٔ مالی" onRetry={invoices.reload}>
          <div className="space-y-3" data-testid="finance-drawer-body">
            {invoices.refreshing ? <p role="status" className="ds-hint">در حال به‌روزرسانی اطلاعات مالی…</p> : null}
            {error ? <Alert tone="danger" testId="finance-drawer-action-error">{error}</Alert> : null}
            {linked.length === 0 && !invoices.loading && !invoices.refreshing && !invoices.error && invoices.data ? (
              <div className="space-y-2" data-testid="finance-drawer-empty">
                {target?.financialStatusCode === "NO_PAYMENT" && !invoices.refreshing ? <StatusBadge tone="neutral">بدون پرداخت</StatusBadge> : null}
                <section className="rounded-xl border border-[var(--ds-border)] p-4 space-y-3">
                  <h3 className="ds-section-title">صورتحساب نوبت</h3>
                  <p className="text-sm">صورتحساب مرتبطی در اطلاعات قابل مشاهده ثبت نشده است.</p>
                  <dl className="grid gap-3 text-sm sm:grid-cols-2">
                    <div><dt className="ds-hint">مبلغ خدمت</dt><dd>مشخص نشده</dd></div>
                    <div><dt className="ds-hint">پرداخت ثبت‌شده</dt><dd>سابقه قابل مشاهده ندارد</dd></div>
                  </dl>
                  <p className="ds-hint">برای ثبت دریافت ابتدا صورتحساب مرتبط لازم است. نبود صورتحساب به معنای تسویه نیست.</p>
                </section>
                <section className="rounded-xl border border-[var(--ds-border)] p-4 space-y-2" aria-label="سوابق مالی">
                  <h3 className="ds-section-title">سوابق دریافت و استرداد</h3>
                  <p className="ds-hint">رسید قابل مشاهده یا قابل استردادی برای این نوبت یافت نشد.</p>
                </section>
                {target && can(P.patientsViewProfile) ? <Link className="ds-btn ds-btn-subtle" href={`/patients/${target.patientId}`}>پرونده بیمار</Link> : null}
              </div>
            ) : linked.length > 1 ? (
              <label className="block text-sm">
                صورتحساب مرتبط
                <select
                  className="ds-input mt-1"
                  value={invoiceId ?? ""}
                  onChange={(e) => { resetOp(); setSelectedId(e.target.value); }}
                  data-testid="finance-drawer-invoice-select"
                >
                  {linked.map((inv, index) => (
                    <option key={inv.id} value={inv.id}>
                      {(inv.invoice_number
                        ? `شماره ${inv.invoice_number}`
                        : `صورتحساب ${formatCount(index + 1)}`) + ` — ${financialStatusFa(inv.financial_status)}`}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            {detail.loading ? <p>در حال دریافت صورتحساب…</p> : null}
            {detail.refreshing ? <p role="status" className="ds-hint">در حال به‌روزرسانی جزئیات…</p> : null}
            {detail.error ? <Alert tone="danger" testId="finance-drawer-detail-error" action={<Button variant="ghost" size="sm" icon="refresh" onClick={detail.reload}>تلاش دوباره</Button>}>{detail.error.message}</Alert> : null}
            {detail.data && !serviceLine ? <p className="ds-hint" data-testid="finance-drawer-no-line">ردیف فعالی برای این نوبت در صورتحساب انتخاب‌شده یافت نشد.</p> : null}
            {detail.data && serviceLine && !detail.error ? (
              <section className="space-y-3" aria-label="جزئیات صورتحساب">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="ds-finance-status-label inline-flex items-center gap-1 rounded-full px-2 py-1" data-finance-tone={financeTone(paymentStatus)} data-testid="finance-drawer-status"><Icon name={financeStatusIcon(paymentStatus)} size="sm" />{financialStatusFa(paymentStatus)}</span>
                  <span className="text-xs text-[var(--ds-text-muted)]">صورتحساب: {invoiceLifecycleFa(detail.data.status)}</span>
                </div>
                {appointmentLines.length > 1 ? (
                  <SelectField label="ردیف خدمت" value={serviceLine.id} onChange={(e) => { resetOp(); setSelectedLine(e.target.value); }}>
                    {appointmentLines.map((line) => <option key={line.id} value={line.id}>{line.description}</option>)}
                  </SelectField>
                ) : null}
                <div>
                  <h4 className="ds-section-title">خلاصه مالی خدمت</h4>
                  <p className="ds-hint">{serviceLine.description}</p>
                </div>
                <dl data-finance-tone={financeTone(paymentStatus)} className="ds-finance-summary space-y-2 rounded-xl border p-3 text-sm">
                  <div className="flex justify-between gap-2"><dt>سهم بیمار</dt><dd className="font-semibold tabular-nums">{formatCount(payable)} ریال</dd></div>
                  <div className="flex justify-between gap-2"><dt>خالص پرداخت</dt><dd className="font-semibold tabular-nums text-emerald-700">{formatCount(paid)} ریال</dd></div>
                  <div className="flex justify-between gap-2 border-t border-[var(--ds-border)] pt-3"><dt className="font-semibold">مانده قابل پرداخت</dt><dd className="ds-finance-summary-balance font-bold tabular-nums" data-testid="finance-drawer-outstanding">{formatCount(outstanding)} ریال</dd></div>
                </dl>
                <div>
                  <h4 className="ds-section-title mb-2">تاریخچهٔ پرداخت</h4>
                  {history.length === 0 ? (
                    <p className="ds-hint">پرداخت ثبت‌شده‌ای نیست.</p>
                  ) : (
                    <ul className="space-y-1 text-sm" data-testid="finance-drawer-payments">
                      {history.map((a) => (
                        <li key={a.id} className="rounded-lg border border-[var(--ds-border)] p-3 space-y-1">
                          <div className="flex justify-between gap-2">
                            <span className="font-medium">{a.allocation_kind === "REVERSE" ? "برگشت تخصیص" : "دریافت"} · {methodLabel(a.payment_method)}</span>
                            <span className={a.allocation_kind === "REVERSE" ? "tabular-nums text-amber-700" : "tabular-nums text-emerald-700"}>{formatCount(a.amount_irr)} ریال</span>
                          </div>
                          {a.occurred_at_utc ? <p className="ds-hint">{formatTehran(a.occurred_at_utc)}</p> : null}
                          {a.receipt_number ? <details className="text-xs"><summary className="cursor-pointer text-[var(--ds-text-muted)]">شماره رسید</summary><span dir="ltr" className="break-all">{a.receipt_number}</span></details> : null}
                          {detailReady && can(P.financeReceiptRecord) && a.allocation_kind === "APPLY" && history.find(item => item.receipt_id === a.receipt_id && item.allocation_kind === "APPLY")?.id === a.id ? <ReceiptMethodEditor key={`${a.receipt_id}:${a.method_revision ?? 0}`} receipt={a} disabled={busy || !!op} onBusy={setBusy} onChanged={() => {setRefresh(v=>v+1);onChanged?.();toast.success("روش دریافت اصلاح شد");}} /> : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <section className="space-y-2" aria-label="سوابق استرداد">
                  <h4 className="ds-section-title">سوابق استرداد وجه</h4>
                  {detail.data.refunds === undefined ? <p className="ds-hint">اطلاعات استرداد از سرور دریافت نشده است.</p> : refundHistory.length === 0 ? <p className="ds-hint">استردادی برای این ردیف ثبت نشده است.</p> : (
                    <ul className="space-y-2" data-testid="finance-drawer-refund-history">
                      {refundHistory.map((r) => <li key={r.id} className="rounded-lg border border-[var(--ds-border)] p-3 text-sm space-y-1">
                        <div className="flex justify-between gap-2 font-semibold"><span>استرداد · {methodLabel(r.refund_method)}</span><span className="text-[var(--ds-danger)] tabular-nums">{formatCount(r.amount_irr)} ریال</span></div>
                        <p>دلیل: {REFUND_REASONS.find((reason) => reason.code === r.reason_code)?.labelFa ?? (r.reason_code === "PATIENT_REQUEST" ? "درخواست بیمار" : "دلیل ثبت‌شده: " + r.reason_code)}</p>
                        <p className="ds-hint">{formatTehran(r.occurred_at_utc)}</p>
                        <details className="text-xs"><summary className="cursor-pointer text-[var(--ds-text-muted)]">شماره استرداد</summary><span dir="ltr" className="break-all">{r.refund_number}</span></details>
                      </li>)}
                    </ul>
                  )}
                </section>
                {target?.intent === "pay" && outstanding <= 0 ? (
                  <p className="ds-hint" data-testid="finance-drawer-pay-none">مانده‌ای برای دریافت وجود ندارد.</p>
                ) : null}
                {blockRepayAfterRefund ? (
                  <p className="ds-hint" role="status" data-testid="finance-drawer-repay-blocked">
                    برای این خدمت استرداد ثبت شده است؛ دریافت مجدد از این کشوی سریع غیرفعال است تا از وصول دوبارهٔ اشتباه جلوگیری شود.
                  </p>
                ) : null}
                {op === "refund" && !refundEligible ? (
                  <p className="ds-hint" role="status" data-testid="finance-drawer-no-refundable">برای این خدمت رسید قابل استردادی در اطلاعات فعلی وجود ندارد.</p>
                ) : null}
                {!op || (op === "refund" && !refundEligible) ? (
                  <div className="space-y-2 border-t border-[var(--ds-border)] pt-3">
                    <h4 className="ds-section-title">عملیات مالی</h4>
                    <div className="ds-drawer-actions">
                    {showPay ? (
                      <>
                        <Button
                          icon="wallet"
                          loading={busy}
                          disabled={busy}
                          onClick={() => void recordPayment("CASH")}
                          data-testid="finance-drawer-pay-cash"
                        >
                          دریافت نقدی
                        </Button>
                        <Button
                          variant="subtle"
                          icon="wallet"
                          loading={busy}
                          disabled={busy}
                          onClick={() => void recordPayment("POS")}
                          data-testid="finance-drawer-pay-pos"
                        >
                          دریافت کارتخوان
                        </Button>
                        <Button variant="subtle" icon="wallet" loading={busy} disabled={busy} onClick={() => void recordPayment("MANUAL_CARD_TRANSFER")} data-testid="finance-drawer-pay-card-transfer">دریافت کارت‌به‌کارت</Button>
                      </>
                    ) : null}
                    {detailReady && can(P.financeInvoicePost) && detail.data.status === "DRAFT" ? (
                      <Button
                        icon="check"
                        loading={busy}
                        disabled={busy}
                        onClick={() => void postDraftInvoice()}
                        data-testid="finance-drawer-post"
                      >
                        ثبت نهایی صورتحساب
                      </Button>
                    ) : null}
                    {detailReady && can(P.financeDiscount) && detail.data.status === "DRAFT" ? (
                      <Button
                        variant="subtle" icon="edit"
                        onClick={() => {
                          setOpOverride("discount");
                          setAmount(0);
                        }}
                        data-testid="finance-drawer-discount"
                      >
                        تخفیف پیش‌نویس
                      </Button>
                    ) : null}
                    {detailReady && can(P.financeAdjustment) && detail.data.status === "POSTED" ? (
                      <Button
                        variant="subtle" icon="edit"
                        onClick={() => {
                          setOpOverride("adjust");
                          setAmount(0);
                        }}
                        data-testid="finance-drawer-adjust"
                      >
                        اصلاح مبلغ خدمت
                      </Button>
                    ) : null}
                    {detailReady && can(P.financeRefund) && refundEligible > 0 ? (
                      <Button
                        variant="warning" icon="refresh"
                        onClick={() => {
                          setOpOverride("refund");
                          setAmount(0);
                        }}
                        data-testid="finance-drawer-refund"
                      >
                        استرداد
                      </Button>
                    ) : null}
                    {can(P.patientsViewProfile) ? (
                      <Link
                        href={`/patients/${detail.data.patient_id}`}
                        className="ds-btn ds-btn-subtle ds-btn-sm"
                        data-testid="finance-drawer-patient-link"
                      >
                        پرونده بیمار
                      </Link>
                    ) : null}
                    </div>
                  </div>
                ) : (
                  <section className="space-y-3 rounded-[var(--ds-radius-md)] border border-[var(--ds-border)] p-3" data-testid="finance-drawer-op">
                    <h4 className="ds-section-title">
                      {op === "discount" ? "ثبت تخفیف" : op === "adjust" ? "اصلاح مبلغ خدمت" : "ثبت استرداد وجه"}
                    </h4>
                    {op === "refund" ? (
                      <SelectField label="دریافت قابل استرداد:" value={apply?.id ?? ""} onChange={(e) => {setSelectedAllocation(e.target.value);setApproved(false);setRefundChoice(null);}}>
                          {refundable.map((item) => <option key={item.id} value={item.id}>{methodLabel(item.payment_method)} · {item.occurred_at_utc ? formatTehran(item.occurred_at_utc) : "زمان نامشخص"} · {formatCount(item.refundable_irr)} ریال</option>)}
                      </SelectField>
                    ) : null}
                    {op === "refund" && apply ? <SelectField label="روش بازگرداندن وجه:" value={refundMethod} disabled={busy} data-testid="finance-drawer-refund-method" onChange={(e)=>{setRefundChoice({id:apply.id,method:e.target.value as StaffPaymentMethod});setApproved(false);}}>{refundMethods(refundOriginalMethod).map(method=><option key={method} value={method}>{methodLabel(method)}</option>)}</SelectField> : null}
                    <SelectField
                      label="دلیل از پیش‌تعریف‌شده"
                      value={reasonCode}
                      onChange={(e) => setReasonCode(e.target.value)}
                      data-testid="finance-drawer-reason"
                      required
                    >
                      <option value="">انتخاب کنید</option>
                      {reasons.map((r) => (
                        <option key={r.code} value={r.code}>
                          {r.labelFa}
                        </option>
                      ))}
                    </SelectField>
                    {reasonRequiresExplanation(reasons, reasonCode) ? (
                      <TextAreaField
                        label="توضیح الزامی"
                        rows={2}
                        maxLength={400}
                        value={reasonText}
                        onChange={(e) => setReasonText(e.target.value)}
                        data-testid="finance-drawer-reason-text"
                      />
                    ) : (
                      <TextAreaField
                        label="توضیح تکمیلی (اختیاری)"
                        rows={2}
                        maxLength={400}
                        value={reasonText}
                        onChange={(e) => setReasonText(e.target.value)}
                        data-testid="finance-drawer-reason-text"
                      />
                    )}
                    <label className="block text-sm">
                      {op === "adjust" ? "تغییر مبلغ بیمار (ریال، منفی = کاهش)" : "مبلغ (ریال)"}
                      <input
                        type="number"
                        min={op === "adjust" ? undefined : 1}
                        className="ds-input mt-1"
                        value={amount || ""}
                        onChange={(e) => {
                          const next = Number(e.target.value) || 0;
                          setAmount(op === "adjust" ? Math.trunc(next) : Math.max(0, next));
                        }}
                        data-testid="finance-drawer-amount"
                      />
                    </label>
                    {Math.abs(amount) >= MONEY_OUT_APPROVAL_THRESHOLD_IRR && op !== "discount" ? (
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={approved}
                          onChange={(e) => setApproved(e.target.checked)}
                          data-testid="finance-drawer-approve"
                        />
                        تأیید خروج وجه بالای آستانهٔ تصویب
                      </label>
                    ) : null}
                    <div className="ds-drawer-actions">
                      <Button
                        variant={op === "refund" ? "warning" : "primary"}
                        disabled={
                          busy || !detailReady ||
                          !reasonCode ||
                          (reasonRequiresExplanation(reasons, reasonCode) && !reasonText.trim()) ||
                          amount === 0 ||
                          (op === "refund" && (!refundEligible || amount > refundEligible)) ||
                          (op !== "discount" && Math.abs(amount) >= MONEY_OUT_APPROVAL_THRESHOLD_IRR && !approved)
                        }
                        title={
                          !reasonCode
                            ? "انتخاب دلیل الزامی است"
                            : reasonRequiresExplanation(reasons, reasonCode) && !reasonText.trim()
                              ? "برای این دلیل، توضیح الزامی است"
                              : amount === 0
                                ? op === "adjust"
                                  ? "تغییر مبلغ نباید صفر باشد"
                                  : "مبلغ باید بزرگ‌تر از صفر باشد"
                                : op === "refund" && !refundEligible
                                  ? "پرداخت قابل استرداد برای این ردیف وجود ندارد"
                                  : op !== "discount" &&
                                      Math.abs(amount) >= MONEY_OUT_APPROVAL_THRESHOLD_IRR &&
                                      !approved
                                    ? "تأیید صریح برای مبلغ بالای آستانه الزامی است"
                                    : undefined
                        }
                        loading={busy}
                        onClick={() => void submitOp()}
                        data-testid="finance-drawer-submit"
                      >
                        {op === "refund" ? "تأیید استرداد" : op === "discount" ? "ثبت تخفیف" : "ثبت اصلاح مبلغ"}
                      </Button>
                      <Button variant="cancel" disabled={busy} onClick={resetOp}>
                        انصراف
                      </Button>
                    </div>
                  </section>
                )}
              </section>
            ) : null}
          </div>
        </QueryBoundary>
      )}
    </Dialog>
  );
}
