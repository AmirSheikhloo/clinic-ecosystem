"use client";

import { InvoiceNotes } from "./InvoiceNotes";
import { InvoiceShareFunding } from "./InvoiceShareFunding";
import { TreatmentPackages } from "./TreatmentPackages";
import { SharedShareBasis } from "./SharedShareBasis";

import { CashierShifts } from "./CashierShifts";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { EmptyState } from "@/components/feedback/EmptyState";
import { QueryBoundary } from "@/components/feedback/QueryBoundary";
import { useSession } from "@/components/session/SessionProvider";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { SelectField } from "@/components/forms/SelectField";
import { JalaliDateField } from "@/components/forms/jalali/JalaliDateField";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { Tabs } from "@/components/ui/Tabs";
import type { PatientRow } from "@/features/patients/types";
import { PrintActions } from "@/features/print/PrintActions";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { apiJson, buildQuery } from "@/lib/api";
import { tehranTodayYmd } from "@/lib/client";
import { formatJalaliDateTime, formatJalaliFromTehranYmd } from "@/lib/format/jalali";
import { clampOffset } from "@/lib/pagination";
import { FinancePerformance } from "./FinancePerformance";
import { InvoicePatientCredit } from "./InvoicePatientCredit";
import { InvoiceBatchRefund } from "./InvoiceBatchRefund";
import { ReceivablesReport } from "./ReceivablesReport";
import { PerformedPerformanceReport } from "./PerformedPerformanceReport";
import { InsuranceSummary } from "./InsuranceSummary";
import { customFinancePeriodBounds, financePeriodBounds } from "./finance-period";
import { parseUuidQueryParam } from "@/lib/deep-links";
import { formatCount } from "@/lib/format/numbers";
import { formatToman } from "@/lib/format/money";
import { MoneyInput } from "@/components/forms/MoneyInput";
import {
  financialStatusFa,
  invoiceLifecycleFa,
  paymentMethodFa,
} from "@/lib/format/operational-status";
import { P } from "@/lib/permissions";
import { continueWorkspace, startWorkspaceReturn, workspaceReturnHref } from "@/lib/workspace-return";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { allocateOutstanding, refundableForApply } from "./receipt-allocation";
import { LineSettlementForm } from "./LineSettlementForm";
import { readSettlementState } from "./line-settlement";
import { ReceiptMethodEditor } from "./ReceiptMethodEditor";
import { HISTORICAL_SOURCE_LABELS } from "./HistoricalInvoiceReview";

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
  receipt_methods?: Array<{method:string;amount_irr:number;count:number}>;
};

type AllocationRow = {
  id: string;
  receipt_id: string;
  invoice_line_id: string;
  allocation_kind: string;
  is_patient_credit?: boolean;
  amount_irr: number;
  payment_method: string;
  original_payment_method?: string;
  receipt_number?: string;
  occurred_at_utc?: string;
  method_revision?: number;
  method_correction_enabled?: boolean;
  refundable_irr?: number;
  reversed_irr?: number;
  refunded_irr?: number;
};

export type InvoiceDetail = {
  id: string;
  invoice_number: string | null;
  status: string;
  aggregate_version?: number;
  patient_id?: string;
  lines: Array<{
    id: string;
    line_status: string;
    line_kind?: string;
    description: string;
    appointment_id?: string | null;
    gross_service_amount?: number;
    discount_amount?: number;
    patient_payable_amount: number;
    adjustment_delta_irr?: number;
  }>;
  allocations: Array<AllocationRow>;
  refunds?: Array<{ id: string; invoice_line_id?: string; amount_irr: number; refund_method?: string; refund_number?: string; occurred_at_utc?: string }>;
  adjustments?: Array<{ id: string; invoice_line_id: string; patient_delta_irr: number; adjustment_kind: string; occurred_at_utc: string }>;
  outstanding: number;
  patient_payable_total?: number;
  adjustment_delta_total?: number;
  allocated_total: number;
  financial_status: string;
  received_attributed_total?: number;
  refunded_total?: number;
  pending_refund_irr?: number;
  historical_evidence?: {
    source_kind: string; source_reference: string; source_sha256: string; agreed_date_tehran: string;
    agreed_amount_irr: number; reason: string; reviewed_at_utc: string; reviewer: string;
  };
};

function LedgerReference({ label, value }: { label: string; value: string }) {
  const [feedback, setFeedback] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback("کپی شد");
    } catch {
      setFeedback("کپی ناموفق بود");
    }
  }
  return <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
    <span>{label}</span><bdi dir="ltr" className="break-all font-mono">{value}</bdi>
    <Button size="sm" variant="ghost" aria-label={`کپی ${label}`} onClick={() => void copy()}>کپی</Button>
    {feedback ? <span role="status">{feedback}</span> : null}
  </div>;
}

/** After reverse-before-refund, balance can reopen as UNPAID — treat refund history as authoritative. */
export function blockRepayAfterRefund(detail: InvoiceDetail): boolean {
  if (!Array.isArray(detail.refunds) || detail.allocations.some(a=>a.allocation_kind === "APPLY" && (a.reversed_irr ?? 0) > (a.refunded_irr ?? 0))) return true;
  const refunded = detail.refunds.reduce((s, r) => s + r.amount_irr, 0);
  if (refunded <= 0) {
    return (
      detail.financial_status === "FULL_REFUND" || detail.financial_status === "PARTIAL_REFUND"
    );
  }
  return detail.allocated_total <= 0 || detail.financial_status === "FULL_REFUND" || detail.financial_status === "PARTIAL_REFUND";
}

function financeTone(fs: string): "ok" | "warn" | "danger" | "neutral" {
  if (fs === "PAID" || fs === "ZERO_PAYABLE") return "ok";
  if (fs === "PARTIAL" || fs === "PARTIAL_REFUND" || fs === "REFUND_PENDING") return "warn";
  if (fs === "FULL_REFUND" || fs === "UNPAID") return "danger";
  return "neutral";
}

const INVOICE_TABS = [
  { id: "invoice-activity", label: "گردش مالی" },
  { id: "invoice-accounting", label: "جزئیات حسابداری" },
  { id: "invoice-notes", label: "یادداشت‌های مالی" },
];

function InvoiceAmount({ amount }: { amount?: number }) {
  return <>{typeof amount === "number" ? <><bdi dir="ltr">{formatToman(amount)}</bdi> تومان</> : "—"}</>;
}

function InvoiceLines({ lines }: { lines: InvoiceDetail["lines"] }) {
  const table = (rows: typeof lines, title: string) => (
    <div className="ds-invoice-line-table">
      <table className="ds-table" aria-label={title}>
        <thead><tr>
          <th scope="col">خدمت</th><th scope="col">مبلغ اولیه</th><th scope="col">تخفیف</th>
          <th scope="col">قابل پرداخت</th><th scope="col">وضعیت ردیف</th>
        </tr></thead>
        <tbody>{rows.map(line => <tr key={line.id}>
          <th scope="row">{line.description}{line.line_kind === "PACKAGE" ? <span className="ds-hint block">بسته درمانی</span> : null}</th>
          <td><InvoiceAmount amount={line.gross_service_amount} /></td>
          <td><InvoiceAmount amount={line.discount_amount} /></td>
          <td><InvoiceAmount amount={line.patient_payable_amount + (line.adjustment_delta_irr ?? 0)} /></td>
          <td>{line.line_status === "ACTIVE" ? line.adjustment_delta_irr ? "تعدیل‌شده" : "فعال" : "خارج از ردیف‌های فعال"}</td>
        </tr>)}</tbody>
      </table>
    </div>
  );
  const active = lines.filter(line => line.line_status === "ACTIVE");
  const historical = lines.filter(line => line.line_status !== "ACTIVE");
  return <section aria-label="ردیف‌های صورتحساب" className="space-y-3">
    {active.length ? table(active, "ردیف‌های فعال صورتحساب") : <p className="ds-hint">ردیف فعالی در صورتحساب وجود ندارد.</p>}
    {historical.length ? <details className="ds-invoice-disclosure">
      <summary>سوابق ردیف‌های خارج‌شده ({formatCount(historical.length)})</summary>
      {table(historical, "سوابق ردیف‌های صورتحساب")}
    </details> : null}
  </section>;
}

const FINANCE_STATUS_VALUES = new Set(["DRAFT", "POSTED", "VOIDED"]);

export function FinanceView() {
  const { can, status, me } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const packageLink = parseUuidQueryParam(params.get("package")) ?? null;
  const patientIdFilter = parseUuidQueryParam(params.get("patient")) ?? "";
  const urlStatus = params.get("status") ?? "";
  const initialStatus = FINANCE_STATUS_VALUES.has(urlStatus) ? urlStatus : "";
  const [refresh, setRefresh] = useState(0);
  const [statusFilter, setStatusFilter] = useState(initialStatus);
  const [referenceInput, setReferenceInput] = useState("");
  const [referenceFilter, setReferenceFilter] = useState("");
  const [offset, setOffset] = useState(0);
  const invoiceLink = parseUuidQueryParam(params.get("invoice")) ?? null;
  const [seenInvoiceLink,setSeenInvoiceLink] = useState(invoiceLink);
  const [selectedId, setSelectedId] = useState<string | null>(invoiceLink);
  const invoiceHeading = useRef<HTMLHeadingElement>(null);
  const [copyStatus, setCopyStatus] = useState("");
  const [tabSelection, setTabSelection] = useState<{ invoiceId: string; tab: string }>();
  const [printInvoice, setPrintInvoice] = useState<string | null>(null);
  const invoiceTab = tabSelection && tabSelection.invoiceId === selectedId ? tabSelection.tab : INVOICE_TABS[0].id;
  const restoreListFocus = useRef<string | null>(null);
  const invoiceOpener = useRef<HTMLElement | null>(null);
  const returnHref = workspaceReturnHref(me?.account_id);
  if (seenInvoiceLink!==invoiceLink) {
    setSeenInvoiceLink(invoiceLink);
    setSelectedId(invoiceLink);
  }
  const [seenUrlStatus, setSeenUrlStatus] = useState(initialStatus);
  if (seenUrlStatus !== initialStatus) {
    setSeenUrlStatus(initialStatus);
    setStatusFilter(initialStatus);
    setOffset(0);
    setSelectedId(invoiceLink);
  }
  const [adjLineId, setAdjLineId] = useState("");
  const [settlementOpen,setSettlementOpen] = useState<"DISCOUNT"|"REFUND"|null>(null);
  const [payAmount, setPayAmount] = useState(0);
  const [busy, setBusy] = useState(false);
  const mutationLock = useRef(false);
  const [periodDays, setPeriodDays] = useState<1 | 7 | 30 | "custom">(1);
  const [periodStart, setPeriodStart] = useState(() => tehranTodayYmd());
  const [periodEnd, setPeriodEnd] = useState(() => tehranTodayYmd());
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const allowed = can(P.financeInvoiceView);
  const bounds = periodDays === "custom" ? customFinancePeriodBounds(periodStart,periodEnd) : financePeriodBounds(periodEnd, periodDays);

  // Reset patient-scoped selection before any request for the changed patient.
  const [seenPatientFilter, setSeenPatientFilter] = useState(patientIdFilter);
  if (seenPatientFilter !== patientIdFilter) {
    setSeenPatientFilter(patientIdFilter);
    setOffset(0);
    setSelectedId(invoiceLink);
    setAdjLineId(""); setSettlementOpen(null);
    setActionMsg(null);
    setActionError(null);
  }
  const receiptIntent = useIdempotencyKey();
  const summary = useApiQuery<FinanceSummary>(
    status === "ready" && can(P.financeSummary) && !selectedId && !patientIdFilter && bounds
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
          reference: referenceFilter || undefined,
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

  const invoicePatient = useApiQuery<Pick<PatientRow, "first_name" | "last_name">>(
    status === "ready" && can(P.patientsViewProfile) && detail.data?.id === selectedId && detail.data?.patient_id
      ? `/api/v1/patients/${detail.data.patient_id}` : null,
  );
  const focusedInvoice = Boolean(selectedId);
  const patientName = invoicePatient.data ? `${invoicePatient.data.first_name} ${invoicePatient.data.last_name}`.trim() : "";

  if (!focusedInvoice && invoices.data && !invoices.loading && !invoices.refreshing && !invoices.error && !busy) {
    const nextOffset = clampOffset(invoices.data.total ?? invoices.data.items.length, 40, offset);
    if (nextOffset !== offset) { setOffset(nextOffset); setSelectedId(null); }
  }
  const activeLines = useMemo(() => (detail.data?.lines ?? []).filter((line) => line.line_status === "ACTIVE"), [detail.data]);
  const grossServiceTotal = activeLines.every(line => typeof line.gross_service_amount === "number")
    ? activeLines.reduce((total, line) => total + (line.gross_service_amount ?? 0), 0) : undefined;
  const initialDiscount = activeLines.reduce((total, line) => total + (line.discount_amount ?? 0), 0);
  const detailReady = !!detail.data && detail.data.id === selectedId && (!patientIdFilter || detail.data.patient_id === patientIdFilter) && !detail.loading && !detail.refreshing && !detail.error;
  const settlementLine = activeLines.find(line=>line.id===adjLineId) ?? activeLines[0];
  const settlement = settlementLine && detail.data ? readSettlementState(settlementLine,detail.data.allocations.filter(a=>a.invoice_line_id===settlementLine.id)) : null;
  const payContext = `${selectedId ?? ""}:${detail.data?.id ?? ""}:${detail.data?.outstanding ?? 0}`;
  const [seenPayContext, setSeenPayContext] = useState(payContext);
  if (seenPayContext !== payContext) {
    setSeenPayContext(payContext);
    setPayAmount(Math.max(0, detail.data?.outstanding ?? 0));
  }
  if (selectedId && detail.error?.status === 404) {
    setSelectedId(null);
    setActionError("صورتحساب انتخاب‌شده یافت نشد؛ فهرست را تازه کنید.");
  }

  const visibleInvoice = Boolean(selectedId && detail.data?.id === selectedId) &&
    (!patientIdFilter || detail.data?.patient_id === patientIdFilter);
  useEffect(() => {
    if (visibleInvoice) invoiceHeading.current?.focus();
    else if (!selectedId && !invoices.loading && restoreListFocus.current) {
      if (invoiceOpener.current?.isConnected) invoiceOpener.current.focus();
      else document.querySelector<HTMLElement>(`[data-open-invoice="${restoreListFocus.current}"]`)?.focus();
      restoreListFocus.current = null;
      invoiceOpener.current = null;
    }
  }, [selectedId, visibleInvoice, invoices.loading]);

  function closeInvoice() {
    restoreListFocus.current = selectedId;
    setSelectedId(null);
    setTabSelection(undefined);
    setAdjLineId("");
    setSettlementOpen(null);
    setCopyStatus("");
    setActionMsg(null);
    setActionError(null);
    if (invoiceLink) {
      const query = new URLSearchParams(params.toString());
      query.delete("invoice");
      router.replace(query.size ? `/finance?${query}` : "/finance", { scroll: false });
    }
  }

  function selectInvoice(id: string) {
    invoiceOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSelectedId(id);
    setTabSelection(undefined);
    setAdjLineId("");
    setSettlementOpen(null);
    setCopyStatus("");
    setActionError(null);
    setActionMsg(null);
  }

  async function copyInvoiceReference(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopyStatus("شناسه کپی شد");
    } catch {
      setCopyStatus("کپی خودکار ممکن نبود. شناسه را از متن انتخاب کنید.");
    }
  }

  if (status === "loading") return <PageSkeleton />;
  if (!allowed && !can(P.financeSummary) && !can(P.cashierShiftManage)) {
    return (
      <main data-testid="finance-page">
        <PageHeader title="امور مالی" description="مشاهدهٔ این بخش نیازمند مجوز مالی است." />
        <EmptyState title="دسترسی ندارید" description="مجوز امور مالی لازم است." />
      </main>
    );
  }

  async function postInvoice() {
    if (busy || mutationLock.current || !detailReady || !detail.data || !can(P.financeInvoicePost) || detail.data.status !== "DRAFT") return;
    const version = detail.data.aggregate_version;
    if (version == null) {
      setActionError("نسخه صورتحساب در دسترس نیست؛ صفحه را تازه کنید");
      return;
    }
    mutationLock.current = true;
    setBusy(true);
    setActionMsg(null);
    setActionError(null);
    const result = await apiJson(`/api/v1/finance/invoices/${detail.data.id}/post`, {
      method: "POST",
      body: { expected_version: version },
      fallbackMessage: "ثبت نهایی صورتحساب ناموفق بود",
    });
    mutationLock.current = false;
    setBusy(false);
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setActionMsg("صورتحساب ثبت نهایی شد");
    setRefresh((v) => v + 1);
  }

  async function recordReceipt(method: "CASH" | "POS" | "MANUAL_CARD_TRANSFER") {
    if (busy || mutationLock.current || !detailReady || !detail.data || !can(P.financeReceiptRecord)) return;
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
    const amount = payAmount;
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > outstanding) {
      setActionError("مبلغ دریافت باید مثبت و حداکثر برابر مانده باشد");
      return;
    }
    const allocations = allocateOutstanding(amount, activeLines, detail.data.allocations);
    if (!allocations) {
      setActionError("تخصیص مبلغ به ردیف‌های خدمت ممکن نیست؛ جزئیات را تازه کنید");
      return;
    }
    mutationLock.current = true;
    setBusy(true);
    setActionMsg(null);
    setActionError(null);
    let receiptKey: string;
    try { receiptKey = receiptIntent.keyFor({ invoice: detail.data.id, amount, method, allocations }); }
    catch { mutationLock.current = false; setBusy(false); setActionError("شناسه یکتای دریافت ساخته نشد؛ هیچ دریافتی ارسال نشده است."); return; }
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
    mutationLock.current = false;
    setBusy(false);
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    receiptIntent.reset();
    setActionMsg(
      `دریافت ${paymentMethodFa(method)} ${formatToman(amount)} تومان ثبت شد`,
    );
    setRefresh((v) => v + 1);
  }


  return (
    <main className="space-y-6" data-testid="finance-page">
      {actionError ? <Alert testId="finance-action-error">{actionError}</Alert> : null}
      {actionMsg ? <Alert tone="ok" testId="finance-action-msg">{actionMsg}</Alert> : null}
      <div className="space-y-6" hidden={focusedInvoice}>
      <PageHeader
        title="امور مالی"
        description="صورتحساب‌ها، دریافت‌ها، تخفیف و استرداد. ثبت پرداخت در محیط آزمایشی است و به درگاه زنده متصل نیست."
        actions={
          <>
          {returnHref&&!selectedId?<Link className="ds-btn ds-btn-navigation" scroll={false} href={returnHref}
            onClick={()=>startWorkspaceReturn(me?.account_id)}>بازگشت به نمای قبلی</Link>:null}
          <Button variant="ghost" icon="refresh" disabled={busy || invoices.refreshing || detail.refreshing || summary.refreshing} onClick={() => setRefresh((v) => v + 1)} data-testid="finance-refresh">
            به‌روزرسانی
          </Button>
          </>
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
      {patientIdFilter && allowed ? <TreatmentPackages key={`${patientIdFilter}:${packageLink ?? ""}`}
        patientId={patientIdFilter} packageId={packageLink} selectedInvoice={selectedId} refresh={refresh}
        canDraft={can(P.financeInvoiceDraft)} canAdjust={can(P.financeAdjustment)}
        canRedeem={can(P.appointmentsDetails) && can(P.appointmentsComplete)}
        onOpenInvoice={selectInvoice} onChanged={()=>setRefresh(v=>v+1)}/> : null}
      {summary.error ? <Alert>{summary.error.message}</Alert> : null}
      {invoices.error ? <Alert testId="finance-error">{invoices.error.message}</Alert> : null}
      {can(P.cashierShiftManage) && !patientIdFilter ? <CashierShifts /> : null}

      {can(P.financeSummary) && !patientIdFilter ? (
        <section className="ds-card grid gap-3 p-4 md:grid-cols-[1fr_auto]" data-testid="finance-period">
          <div className="space-y-2">
            <h2 className="ds-section-title">گزارش دریافت و استرداد</h2>
            <div className="flex flex-wrap gap-2" role="group" aria-label="مدت گزارش مالی">
              {([1, 7, 30] as const).map(days => <Button key={days} size="sm" variant={periodDays === days ? "primary" : "subtle"}
                aria-pressed={periodDays === days} data-testid={`finance-period-${days}`} disabled={busy} onClick={() => setPeriodDays(days)}>{days === 1 ? "یک روز" : days + " روز"}</Button>)}
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => {setPeriodEnd(tehranTodayYmd()); setPeriodDays(1);}}>امروز</Button>
              <Button size="sm" variant={periodDays === "custom" ? "primary" : "subtle"} aria-pressed={periodDays === "custom"} onClick={() => setPeriodDays("custom")} data-testid="finance-period-custom">بازه دلخواه</Button>
            </div>
            {bounds ? <p className="ds-hint tabular-nums" data-testid="finance-period-label">{formatJalaliFromTehranYmd(bounds.firstDay)} تا {formatJalaliFromTehranYmd(periodEnd)} · فقط خلاصه مالی؛ فهرست صورتحساب مستقل است.</p> : <p className="ds-hint">تاریخ پایان معتبر را انتخاب کنید.</p>}
          </div>
          <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-1">
          {periodDays === "custom" ? <JalaliDateField label="از تاریخ" value={periodStart} onChange={setPeriodStart} max={periodEnd} disabled={busy} testId="finance-period-start" /> : null}
          <JalaliDateField label="تا تاریخ" value={periodEnd} onChange={setPeriodEnd} max={tehranTodayYmd()} disabled={busy} testId="finance-period-end" /></div>
          {summary.loading || summary.refreshing ? <p className="ds-hint md:col-span-2" role="status">در حال دریافت گزارش…</p> : null}
        </section>
      ) : null}
      {can(P.financeSummary) && summary.data && !patientIdFilter ? (
        <section className="ds-metric-grid" aria-label="خلاصه مالی بازه انتخاب‌شده" data-testid="finance-summary">
          <div className="ds-card p-4">
            <p className="text-xs text-[var(--ds-text-muted)]">صورتحساب ثبت‌شده (ایجاد در بازه)</p>
            <p className="text-xl font-semibold tabular-nums">{formatCount(summary.data.posted_invoices)}</p>
          </div>
          <div className="ds-card p-4">
            <p className="text-xs text-[var(--ds-text-muted)]">رسیدها</p>
            <p className="text-xl font-semibold tabular-nums">{formatCount(summary.data.receipt_count)}</p>
            <p className="ds-hint tabular-nums">{formatToman(summary.data.receipt_total_irr)} تومان</p>
          </div>
          <div className="ds-card p-4">
            <p className="text-xs text-[var(--ds-text-muted)]">خالص دریافتی (تومان)</p>
            <p className="text-xl font-semibold tabular-nums" data-testid="finance-net">
              {formatToman(summary.data.net_collected_irr)}
            </p>
          </div>
          <div className="ds-card p-4">
            <p className="text-xs text-[var(--ds-text-muted)]">استردادها</p>
            <p className="text-xl font-semibold tabular-nums">{formatCount(summary.data.refund_count)}</p>
            <p className="ds-hint tabular-nums">{formatToman(summary.data.refund_total_irr)} تومان</p>
          </div>
        </section>
      ) : null}

      {can(P.financeSummary) && summary.data?.receipt_methods && !patientIdFilter ? <section className="ds-card p-4 space-y-2" aria-label="تفکیک روش دریافت" data-testid="finance-method-summary"><h3 className="ds-section-title">دریافت‌ها به تفکیک روش</h3><p className="ds-hint">بر اساس آخرین روش اصلاح‌شده هر رسید؛ استردادها جداگانه محاسبه می‌شوند.</p>{summary.data.receipt_methods.map(method=><div key={method.method} className="flex justify-between gap-2 text-sm"><span>{paymentMethodFa(method.method)} · {formatCount(method.count)} رسید</span><span className="tabular-nums">{formatToman(method.amount_irr)} تومان</span></div>)}</section> : null}
      {can(P.financeSummary) && !patientIdFilter ? <FinancePerformance range={bounds} refresh={refresh}/> : null}
      {can(P.financeSummary) && !patientIdFilter ? <ReceivablesReport
        cutoff={bounds?.end} refresh={refresh} initialOpen={params.get("report")==="receivables"}
        canReadTerms={can(P.financeInvoiceView)} canEditTerms={can(P.financeAdjustment)} /> : null}
      {can(P.financeSummary) && can(P.practitionerShareReport) && !patientIdFilter ?
        <PerformedPerformanceReport range={bounds} refresh={refresh} /> : null}
      {can(P.financeSummary) && can(P.patientsViewProfile) && !patientIdFilter ? <InsuranceSummary/> : null}
      {allowed ? (
        <section aria-label="فهرست صورتحساب" data-testid="finance-invoices">
          <form className="mb-3 flex flex-wrap items-end gap-2" onSubmit={event => {
            event.preventDefault();
            setReferenceFilter(referenceInput.trim());
            setOffset(0);
            setSelectedId(null);
          }}>
            <label className="min-w-0 flex-1 text-sm">
              شمارهٔ صورتحساب، رسید یا بازپرداخت
              <input type="search" dir="ltr" className="ds-input mt-1" maxLength={160} value={referenceInput}
                onChange={event => setReferenceInput(event.target.value)} />
            </label>
            <Button type="submit" size="sm" variant="subtle" icon="search">جست‌وجوی شماره</Button>
          </form>
          <div className="mb-3 flex flex-wrap items-end gap-3" data-testid="finance-filters">
            <SelectField
              label="وضعیت صورتحساب"
              value={statusFilter}
              disabled={busy}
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
              مجموع: {invoices.data && !invoices.error ? formatCount(invoices.data.total ?? invoices.data.items.length) : "—"}
            </p>
          </div>
          {invoices.loading || invoices.refreshing ? <p role="status" className="ds-hint">در حال دریافت صورتحساب‌ها…</p> : null}
          {invoices.error ? <Button variant="ghost" onClick={invoices.reload}>تلاش دوباره</Button> : null}
          {!invoices.loading && !invoices.error && invoices.data && invoices.data.items.length === 0 ? (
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
                      {invoiceLifecycleFa(inv.status)} · قابل پرداخت {formatToman(inv.patient_payable_total)} · پرداخت‌شده{" "}
                      {formatToman(inv.allocated_total)} · مانده {formatToman(inv.outstanding)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge tone={financeTone(inv.financial_status)}>
                      {financialStatusFa(inv.financial_status)}
                    </StatusBadge>
                    <Button
                      variant="ghost"
                      disabled={busy || invoices.refreshing || invoices.loading}
                      onClick={() => selectInvoice(inv.id)}
                      data-open-invoice={inv.id}
                      data-testid="finance-open-invoice"
                    >
                      جزئیات
                    </Button>
                    {can(P.patientsViewProfile) ? <Link href={`/patients/${inv.patient_id}`}
                      onClick={event=>{
                        if(!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey)
                          continueWorkspace(me?.account_id,inv.patient_id,event.currentTarget.href);
                      }} className="ds-btn ds-btn-sm ds-btn-navigation">
                      پرونده بیمار
                    </Link> : null}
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
                disabled={busy || offset <= 0}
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
                disabled={busy || offset + 40 >= (invoices.data?.total ?? 0)}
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

      </div>
      {selectedId ? (
        <QueryBoundary
          loading={detail.loading && !detail.data}
          error={detail.error}
          deniedWhat="مشاهدهٔ جزئیات صورتحساب"
          onRetry={detail.reload}
        >
          {detail.data && detail.data.id === selectedId && (!patientIdFilter || detail.data.patient_id === patientIdFilter) ? (
        <article className="ds-card ds-invoice-workspace" data-testid="finance-invoice-detail">
          <div className="ds-invoice-heading">
            <div className="min-w-0 space-y-2">
              <h1 ref={invoiceHeading} tabIndex={-1} className="ds-page-title">جزئیات صورتحساب</h1>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {patientName ? <span className="font-semibold" data-testid="invoice-patient-name">{patientName}</span> : null}
                {activeLines.length ? <span className="ds-hint">{activeLines.length === 1 ? activeLines[0].description : `${formatCount(activeLines.length)} ردیف فعال`}</span> : null}
                <StatusBadge tone={financeTone(detail.data.financial_status)}>
                  {financialStatusFa(detail.data.financial_status)}
                </StatusBadge>
                <span className="ds-hint">{invoiceLifecycleFa(detail.data.status)}</span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {returnHref ? <Link className="ds-btn ds-btn-navigation" href={returnHref} scroll={false} onClick={() => startWorkspaceReturn(me?.account_id)}>
                بازگشت به نمای قبلی
              </Link> : <Button variant="navigation" disabled={busy} onClick={closeInvoice}>بازگشت به صورتحساب‌ها</Button>}
              <Button variant="ghost" icon="refresh" disabled={busy || detail.refreshing} onClick={() => setRefresh(v => v+1)} data-testid="finance-refresh">
                به‌روزرسانی
              </Button>
            </div>
          </div>
          <dl className="ds-invoice-metrics" data-testid="finance-invoice-metrics">
            <div><dt>مبلغ نهایی صورتحساب</dt><dd><InvoiceAmount amount={detail.data.patient_payable_total} /></dd></div>
            {detail.data.status === "DRAFT" ? <>
              <div><dt>مبلغ اولیهٔ خدمات</dt><dd><InvoiceAmount amount={grossServiceTotal} /></dd></div>
              <div><dt>تخفیف اولیه</dt><dd><InvoiceAmount amount={initialDiscount} /></dd></div>
            </> : <>
              <div><dt>مبلغ تسویه‌شده</dt><dd><InvoiceAmount amount={detail.data.allocated_total} /></dd></div>
              {detail.data.status === "POSTED" ? <div><dt>ماندهٔ صورتحساب</dt><dd><InvoiceAmount amount={detail.data.outstanding} /></dd></div> : null}
            </>}
            {detail.data.pending_refund_irr ? <div><dt>نیازمند بازپرداخت</dt><dd><InvoiceAmount amount={detail.data.pending_refund_irr} /></dd></div> : null}
          </dl>
          <InvoiceLines lines={detail.data.lines} />
          <Tabs tabs={INVOICE_TABS} active={invoiceTab} onChange={tab => setTabSelection({ invoiceId: detail.data!.id, tab })}
            label="بخش‌های صورتحساب" className="ds-invoice-tabs" />
          <section id="panel-invoice-activity" aria-labelledby="tab-invoice-activity" role="tabpanel" tabIndex={0}
            hidden={invoiceTab !== "invoice-activity"} className="ds-invoice-panel space-y-4">
            <div className="ds-invoice-actions">
          {detail.refreshing ? <p role="status" className="ds-hint">در حال به‌روزرسانی جزئیات…</p> : null}
          {detailReady && can(P.financeInvoicePost) && detail.data.status === "DRAFT" ? (
            <div className="border-t border-[var(--ds-border)] pt-3">
              <Button loading={busy} onClick={() => void postInvoice()} data-testid="finance-post-invoice">
                ثبت نهایی صورتحساب
              </Button>
            </div>
          ) : null}

          {detailReady && can(P.financeReceiptRecord) &&
          detail.data.status === "POSTED" &&
          detail.data.outstanding > 0 &&
          !blockRepayAfterRefund(detail.data) ? (
            <details className="ds-invoice-disclosure" data-testid="invoice-collect">
              <summary>ثبت دریافت</summary>
              <label className="text-sm ds-invoice-pay-label">
                مبلغ دریافت (تومان، حداکثر {formatToman(detail.data.outstanding)})
                <MoneyInput className="mt-1" disabled={busy} valueIrr={payAmount || ""} maxIrr={detail.data.outstanding} onValueIrrChange={value=>setPayAmount(value || 0)} data-testid="finance-pay-amount" />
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
                <Button variant="subtle" loading={busy} disabled={busy || payAmount <= 0 || payAmount > detail.data.outstanding} onClick={() => void recordReceipt("MANUAL_CARD_TRANSFER")} data-testid="finance-pay-card-transfer">دریافت کارت‌به‌کارت</Button>
              </div>
            </details>
          ) : null}
          {detail.data.status === "POSTED" && blockRepayAfterRefund(detail.data) ? (
            <p className="ds-hint border-t border-[var(--ds-border)] pt-3" data-testid="finance-repay-blocked">
              {detail.data.refunds === undefined ? "اطلاعات استرداد در پاسخ سرور موجود نیست؛ دریافت تا به‌روزرسانی اطلاعات غیرفعال است." : "پس از استرداد، دریافت مجدد از این صفحه غیرفعال است تا ماندهٔ استردادشده با ماندهٔ قابل وصول اشتباه نشود."}
            </p>
          ) : null}
          {detailReady && settlementLine && settlement && detail.data.status === "POSTED" && (can(P.financeAdjustment) || can(P.financeRefund)) ? (
            <details className="ds-invoice-disclosure" data-testid="invoice-settlement">
              <summary>تخفیف و بازپرداخت</summary>
              <SelectMenu label="ردیف خدمت" value={settlementLine.id} disabled={busy}
                onChange={value=>{setAdjLineId(value);setSettlementOpen(null);}} testId="finance-adj-line"
                options={activeLines.map(line=>({ value:line.id,label:line.description }))} />
              {settlementOpen ? <LineSettlementForm key={`${selectedId}:${settlementLine.id}:${settlementOpen}:${JSON.stringify(settlement)}`} invoiceId={detail.data.id} lineId={settlementLine.id} state={settlement} initialOperation={settlementOpen} canDiscount={can(P.financeAdjustment)&&settlementLine.line_kind!=="PACKAGE"} canRefund={can(P.financeRefund)} allowPos={detail.data.allocations.filter(a=>a.invoice_line_id===settlementLine.id&&refundableForApply(a)>0).every(a=>(a.original_payment_method??a.payment_method)==="POS")} disabled={busy} onBusy={setBusy} onDone={message=>{setSettlementOpen(null);setActionMsg(message);setRefresh(v=>v+1);}} onCancel={()=>setSettlementOpen(null)} testPrefix="finance-settlement" /> : <div className="ds-drawer-actions">
                {can(P.financeAdjustment) && settlementLine.line_kind!=="PACKAGE" && settlement.payable_irr > 0 && settlement.pending_irr===0 && !(settlement.paid_irr===settlement.payable_irr && settlement.refundable_irr>0 && can(P.financeRefund)) ? <Button disabled={busy} variant="subtle" data-testid="finance-adjust" onClick={()=>setSettlementOpen("DISCOUNT")}>تخفیف</Button>:null}
                {can(P.financeRefund) && settlement.refundable_irr>0 ? <Button disabled={busy} variant="warning" data-testid="finance-refund" onClick={()=>setSettlementOpen("REFUND")}>{settlement.pending_irr?"ثبت بازپرداخت باقی‌مانده":settlementLine.line_kind==="PACKAGE"?"ثبت بازپرداخت":"بازپرداخت / تخفیف پس از پرداخت"}</Button>:null}
              </div>}
            </details>
          ):null}
          {can(P.financeRefund) && detail.data.status==="POSTED" ? <InvoiceBatchRefund key={`batch-refund:${detail.data.id}`}
            invoiceId={detail.data.id} allocations={detail.data.allocations} lines={detail.data.lines}
            onChanged={()=>{setRefresh(value=>value+1);setActionMsg("استرداد چند ردیف ثبت شد");}} /> : null}
          {can(P.financeReceiptRecord) && detail.data.status==="POSTED" && detail.data.outstanding>0
            && !blockRepayAfterRefund(detail.data) ? <InvoicePatientCredit key={`patient-credit:${detail.data.id}`}
              invoiceId={detail.data.id} lines={detail.data.lines} allocations={detail.data.allocations}
              onChanged={()=>{setRefresh(value=>value+1);setActionMsg("اعتبار بیمار تخصیص یافت");}} /> : null}
            </div>
          <section aria-label="سوابق دریافت و استرداد" className="space-y-3" data-testid="finance-receipt-history">
            <h3 className="ds-section-title">سوابق دریافت و استرداد</h3>
            {detail.data.allocations.length === 0 ? <p className="ds-hint">تخصیص پرداخت ثبت نشده است.</p> : (
              <ul className="space-y-1 text-sm">
                {detail.data.allocations.map((allocation) => <li key={allocation.id} className="ds-invoice-event">
                  <div className="flex w-full flex-wrap justify-between gap-2">
                    <span>{allocation.allocation_kind === "REVERSE" ? "برگشت تخصیص" : allocation.is_patient_credit ? "تخصیص اعتبار" : allocation.allocation_kind === "APPLY" ? "تخصیص وجه دریافتی" : "عملیات نامشخص"} · {paymentMethodFa(allocation.payment_method)} · {detail.data!.lines.find((line) => line.id === allocation.invoice_line_id)?.description ?? "ردیف نامشخص"}</span>
                    <span className="tabular-nums">{formatToman(allocation.amount_irr)} تومان</span>
                  </div>
                  {allocation.occurred_at_utc ? <p className="ds-hint w-full">{formatJalaliDateTime(allocation.occurred_at_utc)}</p> : null}
                  {allocation.receipt_number ? <details className="ds-invoice-reference"><summary>مرجع رسمی رسید</summary>
                    <LedgerReference label="شمارهٔ رسید" value={allocation.receipt_number} />
                  </details> : null}
                  {detailReady && can(P.financeReceiptRecord) && allocation.allocation_kind === "APPLY" && detail.data!.allocations.find(a => a.receipt_id === allocation.receipt_id && a.allocation_kind === "APPLY")?.id === allocation.id ? <ReceiptMethodEditor key={`${allocation.receipt_id}:${allocation.method_revision ?? 0}`} receipt={allocation} disabled={busy} onBusy={setBusy} onChanged={() => {setRefresh(v=>v+1);setActionMsg("روش دریافت اصلاح شد");}} /> : null}
                </li>)}
              </ul>
            )}
            {detail.data.refunds === undefined ? <p className="ds-hint">سوابق بازپرداخت در پاسخ سرور موجود نیست.</p>
              : detail.data.refunds.length === 0 ? <p className="ds-hint">بازپرداختی ثبت نشده است.</p>
              : <ul className="space-y-1 text-sm" data-testid="finance-refund-history">
                {detail.data.refunds.map(refund => <li key={refund.id} className="ds-invoice-event">
                  <div className="flex justify-between gap-2"><span>بازپرداخت وجه · {paymentMethodFa(refund.refund_method ?? "")}
                    {refund.invoice_line_id ? ` · ${detail.data!.lines.find(line => line.id === refund.invoice_line_id)?.description ?? "ردیف نامشخص"}` : ""}</span>
                    <span className="tabular-nums">{formatToman(refund.amount_irr)} تومان</span></div>
                  {refund.occurred_at_utc ? <p className="ds-hint">{formatJalaliDateTime(refund.occurred_at_utc)}</p> : null}
                  {refund.refund_number ? <details className="ds-invoice-reference"><summary>مرجع رسمی بازپرداخت</summary>
                    <LedgerReference label="شمارهٔ بازپرداخت" value={refund.refund_number} />
                  </details> : null}
                </li>)}
              </ul>}
            {detail.data.adjustments?.length ? <ul className="space-y-2 border-t border-[var(--ds-border)] pt-2 text-sm">
              {detail.data.adjustments.map(adjustment => <li key={adjustment.id} className="ds-invoice-event flex flex-wrap justify-between gap-2">
                <span>{adjustment.adjustment_kind === "POST_PAYMENT_DISCOUNT" ? "تخفیف ثبت‌شده" : "تعدیل صورتحساب"} · {formatJalaliDateTime(adjustment.occurred_at_utc)} · {detail.data!.lines.find(line => line.id === adjustment.invoice_line_id)?.description ?? "ردیف نامشخص"}</span>
                <span>{formatToman(adjustment.patient_delta_irr)} تومان</span>
              </li>)}
            </ul> : null}
          </section>          </section>
          <section id="panel-invoice-accounting" aria-labelledby="tab-invoice-accounting" role="tabpanel" tabIndex={0}
            hidden={invoiceTab !== "invoice-accounting"} className="ds-invoice-panel space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>{detail.data.invoice_number ? "شمارهٔ صورتحساب" : "شناسهٔ صورتحساب"}</span>
            <bdi className="font-mono break-all" dir="ltr" data-testid="invoice-reference">
              {detail.data.invoice_number || detail.data.id}
            </bdi>
            <Button size="sm" variant="ghost" onClick={() => void copyInvoiceReference(detail.data!.invoice_number || detail.data!.id)}>
              کپی شناسه
            </Button>
            {copyStatus ? <span role="status" className="ds-hint">{copyStatus}</span> : null}
          </div>
          {detail.data.historical_evidence ? (
            <details className="ds-invoice-disclosure" data-testid="invoice-historical-evidence">
              <summary className="cursor-pointer font-medium">سند مبلغ توافق‌شده</summary>
              <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
                <dt>نوع و مرجع سند</dt>
                <dd>{HISTORICAL_SOURCE_LABELS[detail.data.historical_evidence.source_kind]} · {detail.data.historical_evidence.source_reference}</dd>
                <dt>تاریخ و مبلغ توافق</dt>
                <dd>{formatJalaliFromTehranYmd(detail.data.historical_evidence.agreed_date_tehran)} · {formatToman(detail.data.historical_evidence.agreed_amount_irr)} تومان</dd>
                <dt>بررسی‌کننده و زمان ثبت</dt>
                <dd>{detail.data.historical_evidence.reviewer} · {formatJalaliDateTime(detail.data.historical_evidence.reviewed_at_utc)}</dd>
                <dt>دلیل بازسازی</dt><dd>{detail.data.historical_evidence.reason}</dd>
                <dt>اثر انگشت سند</dt>
                <dd><bdi dir="ltr" className="break-all font-mono">{detail.data.historical_evidence.source_sha256}</bdi></dd>
              </dl>
            </details>
          ) : null}
          <dl className="ds-invoice-accounting" data-testid="finance-invoice-accounting">
            {[
              ["مبلغ اولیهٔ خدمات", grossServiceTotal],
              ["تخفیف اولیه", initialDiscount || undefined],
              ["جمع تعدیل‌ها", detail.data.adjustment_delta_total || undefined],
              ["مبلغ نهایی صورتحساب", detail.data.patient_payable_total],
              ["دریافت مستقیم برای صورتحساب", detail.data.allocations.filter(item => item.allocation_kind === "APPLY" && !item.is_patient_credit)
                .reduce((total, item) => total + item.amount_irr, 0) || undefined],
              ["استفاده از اعتبار قبلی بیمار", detail.data.allocations.filter(item => item.allocation_kind === "APPLY" && item.is_patient_credit)
                .reduce((total, item) => total + item.amount_irr, 0) || undefined],
              ["برگشت تخصیص", detail.data.allocations.filter(item => item.allocation_kind === "REVERSE")
                .reduce((total, item) => total + Math.abs(item.amount_irr), 0) || undefined],
              ["مبلغ تسویه‌شدهٔ صورتحساب", detail.data.allocated_total],
              ["ماندهٔ بدهی صورتحساب", detail.data.status === "POSTED" && detail.data.outstanding > 0 ? detail.data.outstanding : undefined],
              ["بازپرداخت واقعی", detail.data.refunded_total || undefined],
              [detail.data.allocations.some(item => item.is_patient_credit) ? "ماندهٔ وجه منتسب پس از بازپرداخت، با اعتبار قبلی" : "خالص وجه پس از بازپرداخت", detail.data.refunded_total && typeof detail.data.received_attributed_total === "number"
                ? detail.data.received_attributed_total - detail.data.refunded_total : undefined],
              ["مبلغ نیازمند بازپرداخت", detail.data.pending_refund_irr || undefined],
            ].map(([label, amount]) => typeof amount === "number" ? (
              <div key={label} className="flex justify-between gap-2">
                <dt>{label}</dt><dd><bdi dir="ltr">{formatToman(amount)}</bdi> تومان</dd>
              </div>
            ) : null)}
          </dl>
          {can(P.practitionerShareConfigure)&&can(P.financeDiscount) ? <SharedShareBasis key={`shared:${detail.data.id}`}
            invoiceId={detail.data.id} lines={detail.data.lines.filter(line=>line.line_status==="ACTIVE"&&line.appointment_id)}
            onSaved={()=>setRefresh(value=>value+1)}/> : null}
          {can(P.financeAdjustment) && detail.data.status === "POSTED" && detail.data.lines.some(line=>
            line.line_status==="ACTIVE" && (line.gross_service_amount??0)>0 && line.patient_payable_amount===0)
            ? <InvoiceShareFunding key={`funding:${detail.data.id}`} invoiceId={detail.data.id} /> : null}
          {detail.data.status === "POSTED" || detail.data.status === "VOIDED" ? (
            <details key={detail.data.id} className="ds-invoice-disclosure" data-testid="invoice-print"
              onToggle={event => { if (event.currentTarget.open) setPrintInvoice(detail.data!.id); }}>
              <summary>چاپ رسید</summary>
              {printInvoice === detail.data.id ? <PrintActions invoices={[{
                invoiceId: detail.data.id, invoiceNumber: detail.data.invoice_number ?? detail.data.id,
              }]} /> : null}
            </details>
          ) : null}
          </section>
          <section id="panel-invoice-notes" aria-labelledby="tab-invoice-notes" role="tabpanel" tabIndex={0}
            hidden={invoiceTab !== "invoice-notes"} className="ds-invoice-panel">
            <InvoiceNotes key={detail.data.id} invoiceId={detail.data.id} active={invoiceTab === "invoice-notes"} />
          </section>
        </article>
          ) : null}
        </QueryBoundary>
      ) : null}
    </main>
  );
}
