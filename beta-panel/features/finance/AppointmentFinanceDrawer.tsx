"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Alert } from "@/components/feedback/Alert";
import { QueryBoundary } from "@/components/feedback/QueryBoundary";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { useSession } from "@/components/session/SessionProvider";
import { useToast } from "@/components/feedback/Toast";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { Icon } from "@/components/ui/Icon";
import { apiJson, buildQuery } from "@/lib/api";
import { formatCount } from "@/lib/format/numbers";
import {
  financialStatusFa,
  paymentMethodFa,
} from "@/lib/format/operational-status";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { useAppointmentPackageCoverage } from "./TreatmentPackages";
import { rememberWorkspace, restoreDrawerScroll } from "@/lib/workspace-return";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { appointmentLineFinanceStatus } from "./appointment-line-finance";
import { refundableForApply } from "./receipt-allocation";
import { LineSettlementForm } from "./LineSettlementForm";
import { readSettlementState } from "./line-settlement";
import { ReceiptMethodEditor } from "./ReceiptMethodEditor";
import { ADJUSTMENT_REASONS, DISCOUNT_REASONS, REFUND_REASONS } from "./finance-reasons";
import { AppointmentFinanceSummary, Toman, type FinanceFact } from "./AppointmentFinanceSummary";
import type { AppointmentInvoiceDetail, AppointmentInvoiceRow } from "./appointment-finance-types";
import { AppointmentFinanceTimeline, type FinanceTimelineEvent } from "./AppointmentFinanceTimeline";
import type { EvidenceReview } from "./HistoricalInvoiceReview";

export type FinanceDrawerTarget = {
  appointmentId: string;
  patientId: string;
  patientName: string;
  serviceName?: string;
  /** Dashboard read projection, not evidence for a new receipt or refund. */
  financialStatusCode?: string | null;
  /** When set, open directly into a complex workflow (refund reasons stay drawer-only). */
  intent?: "view" | "refund" | "pay";
  invoiceId?: string;
  lineId?: string;
  restoreScrollTop?: number;
};

type FinanceOp = "discount" | "adjust" | "refund";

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
  const { can, status, me } = useSession();
  const toast = useToast();
  const idem = useIdempotencyKey();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [opOverride, setOpOverride] = useState<FinanceOp | null | undefined>(undefined);
  const [selectedId, setSelectedId] = useState(target?.invoiceId ?? "");
  const [selectedLine, setSelectedLine] = useState(target?.lineId ?? "");
  const targetKey = target
    ? `${target.appointmentId}:${target.patientId}:${target.intent ?? "view"}:${target.invoiceId ?? ""}:${target.lineId ?? ""}`
    : "";
  const [seenTargetKey, setSeenTargetKey] = useState(targetKey);
  if (targetKey !== seenTargetKey) {
    setSeenTargetKey(targetKey);
    setOpOverride(undefined);
    setError(null);
    setSelectedId(target?.invoiceId ?? "");
    setSelectedLine(target?.lineId ?? "");
  }
  const intentRefund = target?.intent === "refund" && can(P.financeRefund);
  const op: FinanceOp | null =
    opOverride !== undefined ? opOverride : intentRefund ? "refund" : null;

  const allowed = can(P.financeInvoiceView);
  const canQuote = can(P.financeInvoiceDraft) && can(P.appointmentsDetails);
  const invoices = useApiQuery<{ items: AppointmentInvoiceRow[] }>(
    status === "ready" && allowed && target
      ? `/api/v1/finance/invoices${buildQuery({ patient_id: target.patientId, appointment_id: target.appointmentId, limit: 100 })}`
      : null,
    "بارگذاری صورتحساب‌ها ناموفق بود",
    refresh,
  );
  const linked = (invoices.data?.items ?? []).filter((item) => item.patient_id === target?.patientId);
  const invoiceId = linked.find((item) => item.id === selectedId)?.id ?? linked[0]?.id;
  const detail = useApiQuery<AppointmentInvoiceDetail>(
    status === "ready" && allowed && invoiceId ? `/api/v1/finance/invoices/${invoiceId}` : null,
    "بارگذاری جزئیات صورتحساب ناموفق بود",
    refresh,
  );

  const coverage = useAppointmentPackageCoverage(target && allowed && can(P.appointmentsDetails) && invoices.data && !linked.length
    ? target.appointmentId : undefined,refresh);
  const redeemedPackage = coverage.data?.items.find(item=>item.unit_ordinal!==null);

  const quotePath = target && status === "ready" && allowed && canQuote && invoices.data &&
    !invoices.refreshing && !invoices.error && !linked.length && !redeemedPackage && !coverage.loading
    ? `/api/v1/finance/appointments/${target.appointmentId}` : null;
  const quote = useApiQuery<{
    state: string; price_irr?: number; evidence_review?: EvidenceReview; price_source?: string; can_freeze_tariff?: boolean;
  }>(
    quotePath && target ? `${quotePath}/draft-quote${buildQuery({ patient_id: target.patientId })}` : null,
    "بررسی امکان ایجاد صورتحساب ناموفق بود", refresh,
  );

  async function saveQuotedPrice(operation: "draft" | "agree-tariff") {
    if (!target || !quotePath || quote.data?.state !== "AVAILABLE" || quote.data.price_irr === undefined ||
        quote.loading || quote.refreshing || busy) return;
    setBusy(true);
    setError(null);
    const body = { patient_id: target.patientId, expected_price_irr: quote.data.price_irr };
    try {
      const feedback = toast.capture();
      const result = await apiJson(quotePath + "/" + operation, {
        method: "POST", body, idempotencyKey: idem.keyFor({ operation, appointment: target.appointmentId, body }),
        fallbackMessage: "ایجاد پیش‌نویس ناموفق بود. صورتحساب و تعرفه را دوباره بررسی کنید.",
      });
      if (!result.ok) {
        feedback.failureAfterClose(result.status === 0 || result.status >= 500);
        setError(result.message);
        invoices.reload();
        quote.reload();
        return;
      }
      idem.reset();
      setRefresh((value) => value + 1);
      onChanged?.();
      feedback.success(operation === "draft" ? "پیش‌نویس صورتحساب ایجاد شد" : "مبلغ توافق‌شده ثبت شد");
    } finally {
      setBusy(false);
    }
  }

  const detailMatches = !!target && !!detail.data && detail.data.id === invoiceId && detail.data.patient_id === target.patientId;
  const detailReady = detailMatches && !detail.loading && !detail.refreshing && !detail.error && !invoices.refreshing;
  const appointmentLines = detailMatches
    ? detail.data?.lines.filter((line) => line.appointment_id === target?.appointmentId && line.line_status === "ACTIVE") ?? []
    : [];
  const serviceLine = appointmentLines.find((line) => line.id === selectedLine) ?? appointmentLines[0];
  const lastRestoredTarget = useRef("");
  useEffect(() => {
    if (!targetKey) lastRestoredTarget.current = "";
    if (detailReady && target?.restoreScrollTop && lastRestoredTarget.current !== targetKey) {
      lastRestoredTarget.current = targetKey;
      return restoreDrawerScroll("appointment-finance-drawer", target.restoreScrollTop);
    }
  }, [detailReady, targetKey, target?.restoreScrollTop]);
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
  const blockRepayAfterRefund = pending > 0 || (refundedTotal > 0 && paid <= 0);
  const posted = detail.data?.status === "POSTED";
  const sourceReceipts = history.filter((entry) => entry.allocation_kind === "APPLY");
  const hasCredit = sourceReceipts.some((entry) => entry.is_patient_credit);
  const firstAllocationByReceipt = new Map([...sourceReceipts].reverse().map((item) => [item.receipt_id, item.id]));
  const remaining: FinanceFact = ["outstanding", "مانده قابل پرداخت", outstanding];
  const payableFact: FinanceFact = ["payable", "مبلغ نهایی قابل پرداخت", payable];
  const receivedFact: FinanceFact = ["received", hasCredit ? "وجه منتسب به خدمت، با اعتبار قبلی" : "دریافت بابت این خدمت", received];
  const netLabel = hasCredit ? "ماندهٔ وجه منتسب پس از بازپرداخت، با اعتبار قبلی" : "خالص وجه پس از بازپرداخت";
  const refundedFact: FinanceFact = ["refunded", "بازپرداخت انجام‌شده", refundedTotal];
  let primary: FinanceFact | undefined;
  let secondary: FinanceFact[] = [];
  if (reconciled && paymentStatus !== "UNKNOWN") {
    if (!posted) {
      primary = ["proposed", "مبلغ پیش‌نویس صورتحساب", payable];
    } else {
      switch (paymentStatus) {
        case "PAID":
          primary = ["settled", !hasCredit && received === paid ? "مبلغ پرداخت‌شده" : "مبلغ تسویه‌شده", paid];
          secondary = [remaining];
          break;
        case "PARTIAL":
          primary = remaining;
          secondary = [payableFact, ["settled", "مبلغ تسویه‌شده", paid]];
          break;
        case "UNPAID":
          primary = remaining;
          break;
        case "REFUND_PENDING":
          primary = ["pending", "مبلغ نیازمند بازپرداخت", pending];
          secondary = [
            ...(refundedTotal > 0 ? [refundedFact] : []),
            ...(outstanding > 0 ? [remaining] : []),
          ];
          break;
        case "PARTIAL_REFUND":
          primary = ["net-received", netLabel, netReceived];
          secondary = [receivedFact, refundedFact, ...(outstanding > 0 ? [remaining] : [])];
          break;
        case "FULL_REFUND":
          primary = refundedFact;
          secondary = [["pending", "ماندهٔ بازپرداخت", 0], ...(outstanding ? [remaining] : [])];
          break;
      }
    }
  }
  const timeline: FinanceTimelineEvent[] = [
    ...sourceReceipts.map((entry): FinanceTimelineEvent => ({
      id: entry.id,
      at: entry.occurred_at_utc,
      title: entry.is_patient_credit ? "تخصیص اعتبار بیمار" : `دریافت منتسب · ${paymentMethodFa(entry.payment_method)}`,
      icon: entry.is_patient_credit ? "wallet"
        : entry.payment_method === "CASH" ? "banknote"
          : entry.payment_method === "POS" ? "paymentCard" : "transfer",
      amount: entry.amount_irr,
      flow: entry.is_patient_credit ? undefined : "in",
      action: detailReady && can(P.financeReceiptRecord) && firstAllocationByReceipt.get(entry.receipt_id) === entry.id
        ? <ReceiptMethodEditor key={`${entry.receipt_id}:${entry.method_revision ?? 0}`} receipt={entry} disabled={busy || !!op}
            onBusy={setBusy} onChanged={() => { setRefresh((value) => value + 1); onChanged?.(); toast.success("روش دریافت اصلاح شد"); }} />
        : undefined,
    })),
    ...refundHistory.map((entry): FinanceTimelineEvent => ({
      id: entry.id,
      at: entry.occurred_at_utc,
      title: `بازپرداخت · ${paymentMethodFa(entry.refund_method)}`,
      detail: REFUND_REASONS.find((reason) => reason.code === entry.reason_code)?.labelFa
        ?? (entry.reason_code === "PATIENT_REQUEST" ? "درخواست بیمار" : "بازپرداخت ثبت‌شده"),
      icon: "refresh",
      amount: -entry.amount_irr,
      flow: "out",
    })),
    ...(detail.data?.adjustments ?? []).filter((entry) => entry.invoice_line_id === serviceLine?.id).map((entry): FinanceTimelineEvent => ({
      id: entry.id,
      at: entry.occurred_at_utc,
      title: entry.adjustment_kind === "POST_PAYMENT_DISCOUNT" ? "تخفیف ثبت‌شده" : "تعدیل صورتحساب",
      detail: [...ADJUSTMENT_REASONS, ...DISCOUNT_REASONS].find((reason) => reason.code === entry.reason_code)?.labelFa,
      icon: entry.adjustment_kind === "POST_PAYMENT_DISCOUNT" ? "percent" : "list",
      amount: entry.patient_delta_irr,
    })),
  ];
  if (serviceLine?.discount_amount) {
    timeline.push({ id: `discount-${serviceLine.id}`, title: "تخفیف اولیه", icon: "percent", amount: -serviceLine.discount_amount });
  }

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

  const showPost = detailReady && can(P.financeInvoicePost) && detail.data?.status === "DRAFT";
  const showDraftDiscount = detailReady && can(P.financeDiscount) && detail.data?.status === "DRAFT";
  const showRefund = detailReady && can(P.financeRefund) && refundEligible > 0;
  const showAdjustment = detailReady && settlement && settlement.payable_irr > 0 && settlement.pending_irr === 0
    && can(P.financeAdjustment) && posted && !(outstanding === 0 && showRefund);
  const hasActions = showPay || showPost || showDraftDiscount || showRefund || showAdjustment;

  async function postDraftInvoice() {
    if (!detailReady || !detail.data || !serviceLine || busy || !can(P.financeInvoicePost) || detail.data.status !== "DRAFT") return;
    const version = detail.data.aggregate_version;
    if (version == null) {
      setError("نسخه صورتحساب در دسترس نیست");
      return;
    }
    setBusy(true);
    setError(null);
    const feedback = toast.capture();
    const result = await apiJson(`/api/v1/finance/invoices/${detail.data.id}/post`, {
      method: "POST",
      body: { expected_version: version },
      fallbackMessage: "ثبت نهایی صورتحساب ناموفق بود",
    });
    setBusy(false);
    if (!result.ok) {
      feedback.failureAfterClose(result.status === 0 || result.status >= 500);
      setError(result.message);
      return;
    }
    feedback.success("صورتحساب ثبت نهایی شد");
    setRefresh((v) => v + 1);
    onChanged?.();
  }

  async function recordPayment(method: "CASH" | "POS" | "MANUAL_CARD_TRANSFER") {
    if (!target || busy || !showPay || !detail.data || !serviceLine) return;
    setBusy(true);
    setError(null);
    const body = { invoice_id: detail.data.id, amount_irr: outstanding, payment_method: method, allocations: [{ invoice_line_id: serviceLine.id, amount_irr: outstanding }] };
    const feedback = toast.capture();
    const result = await apiJson("/api/v1/finance/receipts", {
      method: "POST",
      body,
      idempotencyKey: idem.keyFor({ op: "pay", ...body }),
      fallbackMessage: "ثبت پرداخت ناموفق بود",
    });
    setBusy(false);
    if (!result.ok) {
      feedback.failureAfterClose(result.status === 0 || result.status >= 500);
      setError(result.message);
      return;
    }
    idem.reset();
    feedback.success(`پرداخت ${paymentMethodFa(method)} ثبت شد`);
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
      headerActions={target && !busy && !op && can(P.patientsViewProfile) ? <Link className="ds-btn ds-btn-navigation ds-btn-sm" href={`/patients/${target.patientId}`} data-testid="finance-drawer-patient-link"
        onClick={event => {
          if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
            rememberWorkspace(me?.account_id, `/patients/${target.patientId}`, target.appointmentId,
              { kind: "finance", patientId: target.patientId, invoiceId, lineId: serviceLine?.id }, event.currentTarget);
          }
        }}>پرونده بیمار <Icon name="chevronLeft" size="sm" /></Link> : undefined}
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
            {redeemedPackage && target ? <section className="space-y-2" aria-label="پوشش مالی بسته درمان">
              <Alert tone="info">این جلسه در بستهٔ درمان ثبت شده است. دریافت و بازپرداخت از صورتحساب بسته انجام می‌شود.</Alert>
              <Link className="ds-btn ds-btn-navigation" href={`/finance?patient=${target.patientId}&package=${redeemedPackage.id}`}
                onClick={event=>{
                  if(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)return;
                  rememberWorkspace(me?.account_id,event.currentTarget.href,target.appointmentId,
                    {kind:"finance",patientId:target.patientId},event.currentTarget);
                }}>
                مشاهدهٔ دفتر بسته درمان</Link>
            </section> : null}
            {!redeemedPackage && !coverage.loading && linked.length === 0 && !invoices.loading && !invoices.refreshing && !invoices.error && invoices.data ? (
              <div className="space-y-2" data-testid="finance-drawer-empty">
                {target?.financialStatusCode === "NO_PAYMENT" && !invoices.refreshing ? <StatusBadge tone="neutral">بدون پرداخت</StatusBadge> : null}
                <p className="ds-hint">صورتحساب مرتبطی در محدودهٔ دسترسی شما یافت نشد. برای دریافت، مبلغ و ردیف معتبر صورتحساب لازم است.</p>
                {quote.loading || quote.refreshing ? <p className="ds-hint" role="status">در حال بررسی امکان ایجاد صورتحساب…</p> : null}
                {quote.error ? <Alert tone="warn" action={<Button size="sm" variant="ghost" onClick={quote.reload}>بررسی دوباره</Button>}>
                  امکان ایجاد صورتحساب در این محدوده تأیید نشد.
                </Alert> : null}
                {quote.data?.state === "HISTORICAL_PRICE_REQUIRED" ? <>
                  <p className="ds-hint">برای این نوبت مبلغ مورد توافق در زمان ارائهٔ خدمت باید از سند معتبر تأیید شود.</p>
                  {quote.data.evidence_review && target ? <Link className="ds-btn ds-btn-navigation ds-btn-sm"
                    href={`/finance/reconstruct/${target.appointmentId}?patient=${target.patientId}`}
                    onClick={event=>{
                      if(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)return;
                      rememberWorkspace(me?.account_id,event.currentTarget.href,target.appointmentId,
                        {kind:"finance",patientId:target.patientId},event.currentTarget);
                    }}>
                    بررسی سند و بازسازی صورتحساب
                  </Link> : null}
                </> : null}
                {quote.data?.state === "CANCELLED" ? <p className="ds-hint">از این مسیر برای نوبت لغوشده صورتحساب صادر نمی‌شود.</p> : null}
                {quote.data?.state === "PACKAGE_COVERED" ? <p className="ds-hint">صورتحساب این جلسه در دفتر بسته درمان است.</p> : null}
                {quote.data?.state === "RECEPTION_GROUP" ? <p className="ds-hint">صورتحساب این نوبت باید در گردش پرداخت گروه پذیرش بررسی شود.</p> : null}
                {quote.data?.state === "TARIFF_UNAVAILABLE" ? <p className="ds-hint">تعرفهٔ فعال این خدمت در دسترس نیست. پیکربندی خدمت را با مسئول مالی بررسی کنید.</p> : null}
                {(!canQuote || quote.data?.state === "REFER_TO_FINANCE") ? <p className="ds-hint">
                  ایجاد صورتحساب از این مسیر برای محدودهٔ دسترسی شما تأیید نشد. از مسئول مالی بخواهید صورتحساب نوبت را بررسی کند.
                </p> : null}
                {quote.data?.state === "AVAILABLE" && quote.data.price_irr !== undefined && !quote.refreshing ? (
                  <div className="space-y-2" data-testid="finance-draft-quote">
                    <p>{quote.data.price_source === "AGREEMENT" ? "مبلغ توافق‌شده" : "تعرفهٔ قابل تأیید"} · <Toman value={quote.data.price_irr} /></p>
                    <div className="flex flex-wrap gap-2">
                      <Button icon="plus" loading={busy} disabled={busy} onClick={() => void saveQuotedPrice("draft")}
                        data-testid="finance-drawer-create-draft">ایجاد پیش‌نویس صورتحساب</Button>
                      {quote.data.can_freeze_tariff ? <Button variant="subtle" disabled={busy}
                        onClick={() => void saveQuotedPrice("agree-tariff")} data-testid="finance-drawer-agree-tariff">
                        ثبت مبلغ توافق‌شده
                      </Button> : null}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : linked.length > 1 ? (
              <SelectMenu label="صورتحساب مرتبط" value={invoiceId ?? ""} disabled={busy}
                onChange={(id) => { resetOp(); setSelectedId(id); }} testId="finance-drawer-invoice-select"
                options={linked.map((invoice, index) => ({
                  value: invoice.id,
                  label: `صورتحساب ${formatCount(index + 1)} · ${financialStatusFa(invoice.financial_status)}`,
                }))} />
            ) : null}

            {detail.loading ? <p>در حال دریافت صورتحساب…</p> : null}
            {detail.refreshing ? <p role="status" className="ds-hint">در حال به‌روزرسانی جزئیات…</p> : null}
            {detail.error ? <Alert tone="danger" testId="finance-drawer-detail-error" action={<Button variant="ghost" size="sm" icon="refresh" onClick={detail.reload}>تلاش دوباره</Button>}>{detail.error.message}</Alert> : null}
            {detail.data && !serviceLine ? <p className="ds-hint" data-testid="finance-drawer-no-line">ردیف فعالی برای این نوبت در صورتحساب انتخاب‌شده یافت نشد.</p> : null}
            {detail.data && serviceLine && !detail.error ? (
              <section className="space-y-3" aria-label="جزئیات صورتحساب">
                {appointmentLines.length > 1 ? (
                  <SelectMenu label="ردیف خدمت" disabled={busy} value={serviceLine.id}
                    onChange={(id) => { resetOp(); setSelectedLine(id); }}
                    options={appointmentLines.map((line) => ({ value: line.id, label: line.description }))} />
                ) : null}
                <AppointmentFinanceSummary description={serviceLine.description} status={posted ? paymentStatus : "UNKNOWN"}
                  primary={primary} secondary={secondary}
                  footer={<Link className="ds-btn ds-btn-ghost ds-btn-sm" data-testid="finance-drawer-full-invoice"
                    href={`/finance?invoice=${detail.data.id}`}
                    onClick={(event) => {
                      if (target && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                        rememberWorkspace(me?.account_id, `/finance?invoice=${detail.data!.id}`, target.appointmentId,
                          { kind: "finance", patientId: target.patientId, invoiceId: detail.data!.id, lineId: serviceLine.id }, event.currentTarget);
                      }
                    }}>
                    <Icon name="list" size="sm" /> مشاهدهٔ صورتحساب کامل <Icon name="chevronLeft" size="sm" />
                  </Link>} />
                {!reconciled ? <Alert tone="warn">اطلاعات تخصیص ناقص است و ماندهٔ قطعی از این صفحه قابل تشخیص نیست.</Alert> : null}
                {reconciled && pending > 0 && outstanding > 0 ? (
                  <p className="ds-hint">برگشت تخصیص ماندهٔ صورتحساب را تغییر داده است. مبلغ نیازمند بازپرداخت هنوز به بیمار پرداخت نشده و جدا از بدهی صورتحساب ثبت می‌شود.</p>
                ) : null}
                {detail.data.refunds === undefined ? <p className="ds-hint">سوابق بازپرداخت از سرور دریافت نشده است.</p> : null}
                <AppointmentFinanceTimeline events={timeline} refunds={refundHistory.length > 0} />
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
                {!op || (op === "refund" && !refundEligible) ? hasActions ? (
                  <div className="space-y-2 border-t border-[var(--ds-border)] pt-3">
                    <h4 className="ds-section-title">عملیات مالی</h4>
                    <div className="ds-drawer-actions ds-finance-drawer-actions" data-testid="finance-drawer-actions">
                    {showPay ? (
                      <>
                        <Button variant="subtle" icon="paymentCard" loading={busy} disabled={busy}
                          onClick={() => void recordPayment("POS")} data-testid="finance-drawer-pay-pos">دریافت کارت‌خوان</Button>
                        <Button variant="subtle" icon="banknote" loading={busy} disabled={busy}
                          onClick={() => void recordPayment("CASH")} data-testid="finance-drawer-pay-cash">دریافت نقدی</Button>
                        <Button variant="subtle" icon="transfer" loading={busy} disabled={busy}
                          onClick={() => void recordPayment("MANUAL_CARD_TRANSFER")} data-testid="finance-drawer-pay-card-transfer">دریافت کارت‌به‌کارت</Button>
                      </>
                    ) : null}
                    {showPost ? (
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
                    {showDraftDiscount ? (
                      <Button
                        variant="subtle" icon="percent"
                        onClick={() => {
                          setOpOverride("discount");
                        }}
                        data-testid="finance-drawer-discount"
                      >
                        اعمال تخفیف پیش‌نویس
                      </Button>
                    ) : null}
                    {showAdjustment ? (
                      <Button
                        variant="subtle" icon="percent"
                        onClick={() => {
                          setOpOverride("adjust");
                        }}
                        data-testid="finance-drawer-adjust"
                      >
                        اعمال تخفیف
                      </Button>
                    ) : null}
                    {showRefund ? (
                      <Button
                        variant="warning" icon="refresh"
                        onClick={() => {
                          setOpOverride("refund");
                        }}
                        data-testid="finance-drawer-refund"
                      >
                        {settlement?.pending_irr ? "ثبت بازپرداخت باقی‌مانده" : outstanding === 0 && can(P.financeAdjustment) ? "بازپرداخت یا تخفیف پس از پرداخت" : "بازپرداخت وجه"}
                      </Button>
                    ) : null}
                    </div>
                  </div>
                ) : null : (
                  settlement ? <LineSettlementForm key={`${detail.data.id}:${serviceLine.id}:${op}:${JSON.stringify(settlement)}`} invoiceId={detail.data.id} lineId={serviceLine.id} state={settlement} initialOperation={op === "refund" ? "REFUND" : "DISCOUNT"} draft={detail.data.status === "DRAFT"} draftGross={serviceLine.gross_service_amount} canDiscount={detail.data.status === "DRAFT" ? can(P.financeDiscount) : can(P.financeAdjustment)} canRefund={can(P.financeRefund)} allowPos={history.filter(a => refundableForApply(a)>0).every(a => (a.original_payment_method ?? a.payment_method) === "POS")} disabled={busy || !detailReady} onBusy={setBusy} onDone={message=>{toast.success(message);resetOp();setRefresh(v=>v+1);onChanged?.();}} onCancel={resetOp} /> : <Alert tone="danger" action={<Button variant="cancel" onClick={resetOp}>انصراف</Button>}>اطلاعات مالی کامل نیست؛ ابتدا به‌روزرسانی کنید.</Alert>
                )}
              </section>
            ) : null}
          </div>
        </QueryBoundary>
      )}
    </Dialog>
  );
}
