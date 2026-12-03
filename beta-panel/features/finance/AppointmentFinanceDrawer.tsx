"use client";

import { useState } from "react";
import Link from "next/link";
import { Alert } from "@/components/feedback/Alert";
import { QueryBoundary } from "@/components/feedback/QueryBoundary";
import { SelectField } from "@/components/forms/SelectField";
import { useSession } from "@/components/session/SessionProvider";
import { useToast } from "@/components/feedback/Toast";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { Icon } from "@/components/ui/Icon";
import { financeTone, financeStatusIcon } from "@/lib/format/finance-presentation";
import { apiJson, buildQuery } from "@/lib/api";
import { formatCount } from "@/lib/format/numbers";
import { formatToman } from "@/lib/format/money";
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
import { refundableForApply } from "./receipt-allocation";
import { LineSettlementForm } from "./LineSettlementForm";
import { readSettlementState } from "./line-settlement";
import { ReceiptMethodEditor } from "./ReceiptMethodEditor";
import { REFUND_REASONS } from "./finance-reasons";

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
    gross_service_amount?: number;
    appointment_id: string | null;
    service_id: string | null;
    line_kind?: string;
  }>;
  allocations: Array<{
    id: string;
    receipt_id: string;
    is_patient_credit?: boolean;
    invoice_line_id: string;
    allocation_kind: string;
    refundable_irr: number;
    reversed_irr?: number;
    refunded_irr?: number;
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
  const [selectedId, setSelectedId] = useState("");
  const [selectedLine, setSelectedLine] = useState("");
  const targetKey = target
    ? `${target.appointmentId}:${target.patientId}:${target.intent ?? "view"}`
    : "";
  const [seenTargetKey, setSeenTargetKey] = useState(targetKey);
  if (targetKey !== seenTargetKey) {
    setSeenTargetKey(targetKey);
    setOpOverride(undefined);
    setError(null);
    setSelectedId("");
    setSelectedLine("");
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
  const settlement = serviceLine ? readSettlementState(serviceLine, history) : null;
  const refundEligible = settlement?.refundable_irr ?? 0;
  const paid = settlement?.paid_irr ?? 0;
  const payable = settlement?.payable_irr ?? 0;
  const pending = settlement?.pending_irr ?? 0;
  const outstanding = Math.max(0, payable - paid);
  const received = history.filter(item => item.allocation_kind === "APPLY").reduce((sum, item) => sum + item.amount_irr, 0);
  const refundedTotal = refundHistory.reduce((sum, item) => sum + item.amount_irr, 0);
  const netReceived = received - refundedTotal;
  const reconciled = settlement !== null && detail.data?.refunds !== undefined && netReceived >= 0;
  const paymentStatus = appointmentLineFinanceStatus({
    payable, paid, received, refundedTotal, pending, hasHistory: history.length > 0, refundHistoryKnown: reconciled,
  });
  const creditSources = useApiQuery<{items: {id: string; available_irr: string}[]; has_more: boolean}>(
    detailReady && detail.data?.status === "POSTED" && can(P.financeReceiptRecord) && outstanding > 0
      && pending === 0 && !refundedTotal ? `/api/v1/finance/invoices/${invoiceId}/credit` : null,
    "بارگذاری اعتبار بیمار ناموفق بود", refresh,
  );
  const freeCredit = creditSources.data && !creditSources.data.has_more && !creditSources.error
    ? creditSources.data.items.reduce((sum, item) => sum + Number(item.available_irr), 0) : 0;
  const blockRepayAfterRefund = pending > 0 || (refundedTotal > 0 && paid <= 0);
  const methodLabel = (method: string) => paymentMethodFa(method);

  function resetOp() {
    setOpOverride(null);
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
        if (busy) return;
        resetOp();
        onClose();
      }}
      testId="appointment-finance-drawer"
      headerActions={target && !busy && can(P.patientsViewProfile) ? <Link className="ds-btn ds-btn-navigation ds-btn-sm" href={`/patients/${target.patientId}`} data-testid="finance-drawer-patient-link">پرونده بیمار <Icon name="chevronLeft" size="sm" /></Link> : undefined}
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
              </div>
            ) : linked.length > 1 ? (
              <label className="block text-sm">
                صورتحساب مرتبط
                <select
                  className="ds-input mt-1"
                  value={invoiceId ?? ""} disabled={busy}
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
                  <SelectField label="ردیف خدمت" disabled={busy} value={serviceLine.id} onChange={(e) => { resetOp(); setSelectedLine(e.target.value); }}>
                    {appointmentLines.map((line) => <option key={line.id} value={line.id}>{line.description}</option>)}
                  </SelectField>
                ) : null}
                <div>
                  <h4 className="ds-section-title">خلاصه مالی خدمت</h4>
                  <p className="ds-hint">{serviceLine.description}</p>
                </div>
                <dl data-finance-tone={financeTone(paymentStatus)} className="ds-finance-summary space-y-2 rounded-xl border p-3 text-sm">
                  {[
                    ["gross", "مبلغ این ردیف صورتحساب", serviceLine.gross_service_amount],
                    ["discount", "تخفیف اولیه", serviceLine.discount_amount || undefined],
                    ["adjustment", "تعدیل ثبت‌شده", serviceLine.adjustment_delta_irr || undefined],
                    ["payable", "مبلغ نهایی قابل پرداخت", serviceLine.patient_payable_amount + (serviceLine.adjustment_delta_irr ?? 0)],
                    ["received", "دریافت منتسب به این ردیف", reconciled && received > 0 ? received : undefined],
                    ["refunded", "بازپرداخت واقعی", reconciled && refundedTotal > 0 ? refundedTotal : undefined],
                    ["net-received", "خالص وجه پس از بازپرداخت", reconciled && (refundHistory.length > 0 || received !== paid) ? netReceived : undefined],
                    ["allocated", "تخصیص خالص به این ردیف", reconciled && (received !== paid || refundedTotal > 0) ? paid : undefined],
                    ["credit", "اعتبار تخصیص‌نیافتهٔ بیمار", freeCredit > 0 && Number.isSafeInteger(freeCredit) ? freeCredit : undefined],
                    ["outstanding", "ماندهٔ بدهی صورتحساب", reconciled && detail.data.status === "POSTED" && outstanding > 0 ? outstanding : undefined],
                    ["pending", "مبلغ نیازمند بازپرداخت", reconciled && pending > 0 ? pending : undefined],
                  ].map(([key, title, value]) => typeof value === "number" ? (
                    <div className="flex justify-between gap-2" key={key}>
                      <dt>{title}</dt>
                      <dd className="font-semibold tabular-nums" data-testid={`finance-drawer-${key}`}><bdi dir="ltr">{formatToman(value)}</bdi> تومان</dd>
                    </div>
                  ) : null)}
                </dl>
                {!reconciled ? <Alert tone="warn">اطلاعات تخصیص ناقص است و ماندهٔ قطعی از این صفحه قابل تشخیص نیست.</Alert> : null}
                {reconciled && pending > 0 && outstanding > 0 ? (
                  <p className="ds-hint">برگشت تخصیص ماندهٔ صورتحساب را تغییر داده است. مبلغ نیازمند بازپرداخت هنوز به بیمار پرداخت نشده و جدا از بدهی صورتحساب ثبت می‌شود.</p>
                ) : null}
                <div>
                  <h4 className="ds-section-title mb-2">تراکنش‌های این نوبت</h4>
                  {history.length === 0 ? (
                    <p className="ds-hint">پرداخت ثبت‌شده‌ای نیست.</p>
                  ) : (
                    <ul className="space-y-1 text-sm" data-testid="finance-drawer-payments">
                      {history.map((a) => (
                        <li key={a.id} className="rounded-lg border border-[var(--ds-border)] p-3 space-y-1">
                          <div className="flex justify-between gap-2">
                            <span className="font-medium">{a.allocation_kind === "REVERSE" ? "برگشت تخصیص" : a.is_patient_credit ? "تخصیص اعتبار بیمار" : "دریافت منتسب"} · {methodLabel(a.payment_method)}</span>
                            <span className={a.allocation_kind === "REVERSE" ? "tabular-nums text-amber-700" : "tabular-nums text-emerald-700"}>{formatToman(a.amount_irr)} تومان</span>
                          </div>
                          {a.occurred_at_utc ? <p className="ds-hint">{formatTehran(a.occurred_at_utc)}</p> : null}

                          {detailReady && can(P.financeReceiptRecord) && a.allocation_kind === "APPLY" && history.find(item => item.receipt_id === a.receipt_id && item.allocation_kind === "APPLY")?.id === a.id ? <ReceiptMethodEditor key={`${a.receipt_id}:${a.method_revision ?? 0}`} receipt={a} disabled={busy || !!op} onBusy={setBusy} onChanged={() => {setRefresh(v=>v+1);onChanged?.();toast.success("روش دریافت اصلاح شد");}} /> : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <section className="space-y-2" aria-label="سوابق استرداد">
                  <h4 className="ds-hint">بازپرداخت وجه</h4>
                  {detail.data.refunds === undefined ? <p className="ds-hint">اطلاعات استرداد از سرور دریافت نشده است.</p> : refundHistory.length === 0 ? <p className="ds-hint">استردادی برای این ردیف ثبت نشده است.</p> : (
                    <ul className="space-y-2" data-testid="finance-drawer-refund-history">
                      {refundHistory.map((r) => <li key={r.id} className="rounded-lg border border-[var(--ds-border)] p-3 text-sm space-y-1">
                        <div className="flex justify-between gap-2 font-semibold"><span>استرداد · {methodLabel(r.refund_method)}</span><span className="text-[var(--ds-danger)] tabular-nums">{formatToman(r.amount_irr)} تومان</span></div>
                        <p>دلیل: {REFUND_REASONS.find((reason) => reason.code === r.reason_code)?.labelFa ?? (r.reason_code === "PATIENT_REQUEST" ? "درخواست بیمار" : "دلیل ثبت‌شده: " + r.reason_code)}</p>
                        <p className="ds-hint">{formatTehran(r.occurred_at_utc)}</p>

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
                        }}
                        data-testid="finance-drawer-discount"
                      >
                        تخفیف پیش‌نویس
                      </Button>
                    ) : null}
                    {detailReady && settlement && settlement.payable_irr > 0 && settlement.pending_irr === 0 && can(P.financeAdjustment) && detail.data.status === "POSTED" && !(outstanding === 0 && refundEligible > 0 && can(P.financeRefund)) ? (
                      <Button
                        variant="subtle" icon="edit"
                        onClick={() => {
                          setOpOverride("adjust");
                        }}
                        data-testid="finance-drawer-adjust"
                      >
                        تخفیف
                      </Button>
                    ) : null}
                    {detailReady && can(P.financeRefund) && refundEligible > 0 ? (
                      <Button
                        variant="warning" icon="refresh"
                        onClick={() => {
                          setOpOverride("refund");
                        }}
                        data-testid="finance-drawer-refund"
                      >
                        {settlement?.pending_irr ? "ثبت بازپرداخت باقی‌مانده" : outstanding === 0 && can(P.financeAdjustment) ? "استرداد / تخفیف پس از پرداخت" : "استرداد"}
                      </Button>
                    ) : null}
                    </div>
                  </div>
                ) : (
                  settlement ? <LineSettlementForm key={`${detail.data.id}:${serviceLine.id}:${op}:${JSON.stringify(settlement)}`} invoiceId={detail.data.id} lineId={serviceLine.id} state={settlement} initialOperation={op === "refund" ? "REFUND" : "DISCOUNT"} draft={detail.data.status === "DRAFT"} canDiscount={detail.data.status === "DRAFT" ? can(P.financeDiscount) : can(P.financeAdjustment)} canRefund={can(P.financeRefund)} allowPos={history.filter(a => refundableForApply(a)>0).every(a => (a.original_payment_method ?? a.payment_method) === "POS")} disabled={busy || !detailReady} onBusy={setBusy} onDone={message=>{toast.success(message);resetOp();setRefresh(v=>v+1);onChanged?.();}} onCancel={resetOp} /> : <Alert tone="danger" action={<Button variant="cancel" onClick={resetOp}>انصراف</Button>}>اطلاعات مالی کامل نیست؛ ابتدا به‌روزرسانی کنید.</Alert>
                )}
              </section>
            ) : null}
          </div>
        </QueryBoundary>
      )}
    </Dialog>
  );
}
