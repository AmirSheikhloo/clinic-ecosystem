"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { Icon } from "@/components/ui/Icon";
import { formatJalaliInput } from "@/lib/calendar/jalali-input";
import { Button } from "@/components/ui/Button";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { apiJson } from "@/lib/api";
import { allocateFixedDiscountIrr, CheckoutIntentStore } from "@/lib/checkout-intent";
import { appointmentIdForLine } from "./checkout-line-binding";
import { formatToman } from "@/lib/format/money";
import { MoneyInput } from "@/components/forms/MoneyInput";
import { SegmentedControl } from "@/components/forms/SegmentedControl";
import { financialStatusFa } from "@/lib/format/operational-status";
import { P } from "@/lib/permissions";
import { useSession } from "@/components/session/SessionProvider";
import { PrintActions } from "@/features/print/PrintActions";
import { tehranTodayJalaliLabel } from "@/lib/tehran";
import { groupDeskCartLines } from "./group-desk-cart-lines";
import { CartRowActions } from "./CartRowActions";
import type { DeskDiscount } from "./ReviewDiscounts";
import type { DraftServiceLine, Patient } from "./types";
import type { BookedSummary } from "./useDeskBookingState";

type Props = {
  departmentNames?: Map<string, string>;
  summaryOnly?: boolean;
  reviewOnly?: boolean;
  discount: DeskDiscount;
  onDiscountChange: (value: DeskDiscount)=>void;
  onConfirmReview?: ()=>void;
  resourceNames?: Map<string,string>;
  onClearCart?: () => void;
  onReview?: () => void;
  reviewDisabled?: boolean;
  onAddPatient?: () => void;
  onBusyChange?: (busy: boolean) => void;
  patient: Patient | null;
  lines: DraftServiceLine[];
  draft?: DraftServiceLine | null;
  onRemove?: (key: string) => void;
  onEdit?: (line: DraftServiceLine) => void;
  lastBooking?: BookedSummary | null;
  onCleared?: () => void;
};

type CheckoutResult = {
  id: string;
  invoice_number: string | null;
  status: string;
  receipt_id: string | null;
  patient_payable_total: number;
  allocated_total: number;
  outstanding: number;
  financial_status: string;
  received_irr?: number;
  applied_irr?: number;
  unapplied_credit_irr?: number;
};

/** Live reception cashier: durable intent key + server-tariff checkout. */
export function CashierPanel({ patient, lines, draft, onRemove, onEdit, lastBooking, onCleared, summaryOnly = false, reviewOnly = false, discount, onDiscountChange, onConfirmReview, resourceNames, departmentNames, onClearCart, onReview, reviewDisabled, onAddPatient, onBusyChange }: Props) {
  const { can } = useSession();
  const intentStore = useRef(new CheckoutIntentStore());
  // Preview and submit use the same queued lines — live draft is display-only until added.
  const checkoutLines = lines;
  const previewTotal = checkoutLines.reduce((sum, line) => sum + line.priceIrr, 0);
  const {mode:discountMode, fixed:discountFixed,bps:discountBps}=discount;
  const [payMethod, setPayMethod] = useState<"CASH" | "POS" | "MANUAL_CARD_TRANSFER" | "NONE">("CASH");
  const [payAmount, setPayAmount] = useState<number | "">("");
  const [acceptCredit, setAcceptCredit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CheckoutResult | null>(null);
  const [resultPatientDisplay, setResultPatientDisplay] = useState<string>("بیمار");
  const [resultLines, setResultLines] = useState<
    Array<{ description: string; amountIrr: number }>
  >([]);
  const [resultDiscountIrr, setResultDiscountIrr] = useState(0);
  const [resultPayMethod, setResultPayMethod] = useState<"CASH" | "POS" | "MANUAL_CARD_TRANSFER" | "NONE">("NONE");

  // Reset patient-specific UI before render; the busy guard remains active until the old request settles.
  const patientId = patient?.patient_profile_id ?? null;
  const [seenPatientId, setSeenPatientId] = useState(patientId);
  if (seenPatientId !== patientId) {
    setSeenPatientId(patientId);
    setResult(null);
    setResultPatientDisplay("بیمار");
    setResultLines([]);
    setResultDiscountIrr(0);
    setResultPayMethod("NONE");
    setError(null);
    setPayAmount("");
    setAcceptCredit(false);
    setPayMethod("CASH");
  }
  const committedPatient = useRef<{ id: string | null } | null>(null);
  useLayoutEffect(() => {
    committedPatient.current = { id: patientId };
    return () => { committedPatient.current = null; };
  }, [patientId]);

  const canPost = can(P.financeInvoiceDraft) && can(P.financeInvoicePost);
  const canPay = canPost && can(P.financeReceiptRecord);
  const canDiscount = can(P.financeDiscount);
  const unsavedDraft = Boolean(draft);
  const acrossDepartments = new Set(checkoutLines.map(line => line.departmentId).filter(Boolean)).size > 1;
  const missingGroupBooking = acrossDepartments && checkoutLines.some(line => !line.appointmentId);

  const fixedCuts =
    canDiscount && discountFixed > 0
      ? allocateFixedDiscountIrr(
          checkoutLines.map((line) => line.priceIrr),
          discountFixed,
        )
      : checkoutLines.map(() => 0);
  const bpsCut = canDiscount && discountBps > 0 ? checkoutLines.reduce((sum,line)=>sum+Math.floor(line.priceIrr*discountBps/10_000),0) : 0;
  // Preview matches submission: either fixed OR percent (not both) — server rejects combine.
  const usingFixed = discountFixed > 0;
  const usingBps = !usingFixed && discountBps > 0;
  const payablePreview = Math.max(
    0,
    previewTotal - (usingFixed ? fixedCuts.reduce((s, v) => s + v, 0) : bpsCut),
  );

  const overpayment = canPay && payMethod !== "NONE" && payAmount !== "" && payAmount > payablePreview;
  const creditAccepted = overpayment && acceptCredit;
  const checkoutComplete = !summaryOnly && !reviewOnly && !!result && checkoutLines.length === 0 && !draft;

  async function checkout(mode: "post_only" | "pay") {
    if (summaryOnly || reviewOnly || !patient || checkoutLines.length === 0 || busy || unsavedDraft || missingGroupBooking) return;
    if (mode === "pay" && !canPay) return;
    if (mode === "post_only" && !canPost) return;
    if (checkoutLines.some(line=>!line.appointmentId)) {setError("ابتدا نوبت‌ها را تأیید کنید.");return;}
    if (discountFixed > 0 && discountBps > 0) {
      setError("نمی‌توان تخفیف ثابت و درصدی را هم‌زمان اعمال کرد");
      return;
    }
    setBusy(true);
    onBusyChange?.(true);
    setError(null);

    const submittedLines = checkoutLines.map((line, idx) => ({
      service_id: line.serviceId,
      appointment_id: appointmentIdForLine(line, lastBooking),
      description: line.serviceName,
      discount_amount: usingFixed && canDiscount ? fixedCuts[idx] ?? 0 : 0,
      discount_percent_bps: usingBps && canDiscount ? discountBps : null,
      charge_without_service_reason:
        appointmentIdForLine(line, lastBooking) == null ? "desk_manual_charge_authorized" : null,
    }));

    const paymentAmount =
      mode === "pay" && payMethod !== "NONE"
        ? Number(payAmount === "" ? payablePreview : payAmount)
        : null;

    const body = {
      patient_id: patient.patient_profile_id,
      post: true,
      accept_unapplied_credit: mode === "pay" && creditAccepted,
      payment_method: mode === "pay" && payMethod !== "NONE" ? payMethod : null,
      payment_amount_irr: paymentAmount,
      lines: submittedLines,
    };

    const intentKey = intentStore.current.keyFor({
      patientId: patient.patient_profile_id,
      lineServiceIds: checkoutLines.map((l) => l.serviceId),
      lineAppointmentIds: submittedLines.map((l) => l.appointment_id),
      discountFixed: usingFixed ? Math.min(discountFixed,previewTotal) : 0,
      discountBps: usingBps ? discountBps : 0,
      payMethod: mode === "pay" ? payMethod : "NONE",
      paymentAmountIrr: paymentAmount,
      acceptCredit: mode === "pay" && creditAccepted,
      post: true,
    });

    const requestContext = committedPatient.current;
    const response = await apiJson<CheckoutResult>("/api/v1/finance/desk-checkout", {
      method: "POST",
      body,
      idempotencyKey: intentKey,
      fallbackMessage: "ثبت صورتحساب ناموفق بود",
    });
    if (response.ok) intentStore.current.complete();
    setBusy(false);
    onBusyChange?.(false);
    // The receipt belongs to the submitted patient, never the patient now on screen.
    if (!requestContext || requestContext !== committedPatient.current || requestContext.id !== patient.patient_profile_id) return;
    if (!response.ok) {
      setError(response.message);
      return;
    }
    setResult(response.data);
    setResultPatientDisplay(
      patient ? `${patient.first_name} ${patient.last_name}` : "بیمار",
    );
    setResultLines(
      lines.map((line) => ({ description: line.serviceName, amountIrr: line.priceIrr })),
    );
    setResultDiscountIrr(
      usingFixed ? fixedCuts.reduce((s, v) => s + v, 0) : usingBps ? bpsCut : 0,
    );
    setResultPayMethod(mode === "pay" && payMethod !== "NONE" ? payMethod : "NONE");
    onCleared?.();
  }

  return (
    <section className={`ds-card space-y-3 ${summaryOnly ? "desk-cart-card" : "p-5"}`} aria-label="صندوق پذیرش" data-testid="cashier-panel">
      <div className="desk-cart-heading"><h2 className="ds-section-title"><span className="desk-cart-title-icon"><Icon name="wallet" size="lg"/></span>{checkoutComplete ? "صورتحساب ثبت شد" : summaryOnly ? "پیش‌فاکتور موقت" : reviewOnly ? "بازبینی صورتحساب بیمار" : "ثبت و پرداخت"}</h2>{summaryOnly ? <div className="desk-cart-tools">{onClearCart && checkoutLines.length ? <button type="button" className="desk-cart-clear" onClick={onClearCart} data-testid="desk-clear-cart"><Icon name="trash" size="sm"/> پاک کردن سبد</button> : null}<span className="desk-cart-count">{checkoutLines.length} آیتم</span></div> : null}</div>
      <p className={summaryOnly ? "sr-only" : "text-sm"} data-testid="invoice-patient">
        بیمار:{" "}
        <span className="font-medium">
          {patient ? `${patient.first_name} ${patient.last_name}` : "—"}
        </span>
      </p>
      {!checkoutComplete ? <div className={!summaryOnly && !reviewOnly && canPost ? "grid gap-5 lg:grid-cols-2 lg:items-start" : "space-y-3"}>
      <div className="min-w-0 space-y-3">
      {acrossDepartments ? <p className="ds-hint" data-testid="cashier-shared-department-hint">
        {missingGroupBooking ? "برای تسویهٔ مشترک، ابتدا گروه پذیرش را ثبت کنید."
          : "پرداخت نقدی یا کارت‌خوان این گروه به شیفت فعال صندوق مرکزی نیاز دارد."}
      </p> : null}
      {checkoutLines.length === 0 && !draft ? (
        <p className="ds-hint">هنوز خدمتی به پیش‌فاکتور اضافه نشده است.</p>
      ) : (
        <ul className="space-y-2" data-testid="invoice-lines">
          {groupDeskCartLines(checkoutLines).map(({line, count, total}) => (
            <li
              key={line.key}
              className="desk-cart-line"
              data-testid="invoice-line"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="desk-cart-line-title">{line.serviceName}{line.resourceIds.some(id=>resourceNames?.has(id)) ? <span> | {line.resourceIds.map(id=>resourceNames?.get(id)).filter(Boolean).join("، ")}</span> : null}</p>
                  <div className="desk-cart-meta"><p className="desk-cart-line-date" dir="ltr">{line.localStart ? formatJalaliInput(line.localStart.split("T")[0]) + " - " + line.localStart.split("T")[1]?.slice(0,5) : "—"}</p>{count>1 ? <b className="desk-cart-count" dir="ltr">×{count}</b> : null}</div>
                  {line.departmentId && departmentNames?.get(line.departmentId) ? <p className="ds-hint">{departmentNames.get(line.departmentId)}</p> : null}
                </div>
                <div className="shrink-0 text-end">
                  <p className="tabular-nums font-medium">{formatToman(total)} تومان</p>
                  {summaryOnly && (onRemove || onEdit) ? <CartRowActions label={line.serviceName} disabled={busy}
                    onEdit={!line.appointmentId && onEdit ? ()=>onEdit(line) : undefined}
                    onRemove={onRemove ? ()=>onRemove(line.key) : undefined}
                    removeMessage={line.appointmentId ? "ردیف از سبد حذف می‌شود، اما نوبت ثبت‌شده باقی می‌ماند." : count>1 ? "یک مورد از این خدمت از سبد حذف می‌شود." : undefined}
                    testId="invoice-line-actions"/> : null}
                </div>
              </div>
            </li>
          ))}
          {draft ? (
            <li
              className="rounded-[var(--ds-radius-md)] border border-dashed border-[var(--ds-border-strong)] px-3 py-2 text-sm"
              data-testid="invoice-live-draft"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium truncate">{draft.serviceName}</p>
                  <p className="text-xs text-[var(--ds-text-muted)]">هنوز به پیش‌فاکتور اضافه نشده — در جمع صندوق لحاظ نمی‌شود</p>
                </div>
                <p className="shrink-0 tabular-nums font-medium">{formatToman(draft.priceIrr)} تومان</p>
              </div>
            </li>
          ) : null}
        </ul>
      )}

      <div className={summaryOnly ? "desk-cart-total" : "flex items-center justify-between border-t border-[var(--ds-border)] pt-3 text-sm font-semibold"}>
        <span>{summaryOnly ? "جمع کل" : "جمع ناخالص"}</span>
        <span className="tabular-nums" data-testid="invoice-total">
          {formatToman(previewTotal)} تومان
        </span>
      </div>

      {summaryOnly ? <div className="space-y-2">
        <Button variant="primary" icon="arrowLeft" className="w-full" disabled={reviewDisabled || busy} onClick={onReview} data-testid="desk-goto-review">بازبینی صورتحساب</Button>
        {onAddPatient ? <Button variant="ghost" icon="patients" className="w-full" disabled={busy} onClick={onAddPatient} data-testid="desk-add-multi-patient">سبد چندبیمار</Button> : null}
      </div> : null}
      {reviewOnly && canDiscount ? (
        <div className="space-y-2">
          <span className="ds-field-label">تخفیف</span>
          <SegmentedControl label="نوع تخفیف" value={discountMode} testId="cashier-discount-mode" options={[
            {value:"none",label:"بدون تخفیف",testId:"cashier-discount-none"},
            {value:"fixed",label:"مبلغ ثابت",testId:"cashier-discount-fixed-mode"},
            {value:"percent",label:"درصدی",testId:"cashier-discount-percent-mode"},
          ]} onChange={mode => {
            if (mode === discountMode) return;
            onDiscountChange({mode,fixed:0,bps:0});
            setAcceptCredit(false);
          }} />
          {discountMode === "fixed" ? (
            <label className="block text-sm">
              مبلغ تخفیف (تومان)
              <MoneyInput className="mt-1" valueIrr={discountFixed || ""} maxIrr={previewTotal} onValueIrrChange={value => {onDiscountChange({mode:"fixed",fixed:value || 0,bps:0}); setAcceptCredit(false);}} data-testid="cashier-discount" />
            </label>
          ) : discountMode === "percent" ? (
            <label className="block text-sm">
              درصد تخفیف
              <input type="number" min={0} max={100} step={0.01} className="ds-input mt-1"
                value={discountBps / 100} onChange={e => {onDiscountChange({mode:"percent",fixed:0,bps:Math.round(Math.max(0, Math.min(100, Number(e.target.value) || 0)) * 100)}); setAcceptCredit(false);}}
                data-testid="cashier-discount-bps" />
            </label>
          ) : null}
        </div>
      ) : null}

      {!summaryOnly ? <div className="flex items-center justify-between text-sm">
        <span>قابل پرداخت پس از تخفیف</span>
        <span className="tabular-nums font-semibold" data-testid="cashier-payable">
          {formatToman(payablePreview)} تومان
        </span>
      </div> : null}
      </div>

      {reviewOnly ? <Button className="w-full" icon="arrowLeft" disabled={!lines.length || reviewDisabled || busy} onClick={onConfirmReview} data-testid="desk-review-confirm">تأیید نوبت‌ها و ادامه به پرداخت</Button> : null}
      {!summaryOnly && !reviewOnly && canPost ? (
        <div className="min-w-0 space-y-3 border-t border-[var(--ds-border)] pt-3 lg:border-t-0 lg:border-s lg:ps-5 lg:pt-0">
          <h3 className="ds-section-title">دریافت وجه</h3>
          <p className="ds-hint">ثبت دستی / آزمایشی؛ بدون اتصال بانکی</p>
          {canPay ? (
            <div className="grid grid-cols-2 gap-2" role="group" aria-label="روش پرداخت">
              {(["CASH", "POS", "MANUAL_CARD_TRANSFER", "NONE"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`ds-btn min-h-[44px] justify-center ${payMethod === m ? "ds-btn-primary" : "ds-btn-ghost"}`}
                  aria-pressed={payMethod === m}
                  onClick={() => { setPayMethod(m); setAcceptCredit(false); }}
                  data-testid={`cashier-pay-${m.toLowerCase()}`}
                >
                  {m === "CASH" ? "نقد" : m === "POS" ? "کارتخوان" : m === "MANUAL_CARD_TRANSFER" ? "کارت‌به‌کارت" : "بدون دریافت"}
                </button>
              ))}
            </div>
          ) : (
            <p className="ds-hint">مجوز ثبت رسید ندارید — فقط ثبت صورتحساب بدون پرداخت ممکن است.</p>
          )}
          {canPay && payMethod !== "NONE" ? (
            <>
              <label className="block text-sm">
                مبلغ دریافتی (تومان)
                <MoneyInput className="mt-1" valueIrr={payAmount} placeholder={formatToman(payablePreview)} onValueIrrChange={value => {setPayAmount(value); setAcceptCredit(false);}} data-testid="cashier-pay-amount" />
              </label>
              {overpayment ? <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={acceptCredit}
                  onChange={(e) => setAcceptCredit(e.target.checked)}
                  data-testid="cashier-accept-credit"
                />
                پذیرش اضافه پرداخت به‌عنوان اعتبار بیمار
              </label> : null}
            </>
          ) : null}
          {(() => {
            const checkoutBlocked = busy
              ? "در حال ارسال درخواست…"
              : !patient
                ? "ابتدا بیمار را انتخاب کنید"
                : missingGroupBooking
                  ? "ثبت گروه پذیرش پیش از تسویه الزامی است"
                : unsavedDraft
                  ? "ابتدا خدمت جاری را با «افزودن به صورتحساب» ثبت کنید"
                  : checkoutLines.length === 0
                    ? "حداقل یک خدمت یا قلم صورتحساب لازم است"
                    : undefined;
            return (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="primary"
              disabled={Boolean(checkoutBlocked)}
              title={checkoutBlocked}
              aria-disabled={Boolean(checkoutBlocked)}
              onClick={() => void checkout(canPay && payMethod !== "NONE" ? "pay" : "post_only")}
              data-testid="cashier-checkout"
            >
              {canPay && payMethod !== "NONE" ? "ثبت و دریافت" : "ثبت بدون دریافت"}
            </Button>
            {canPay && payMethod !== "NONE" ? (
              <Button
                type="button"
                variant="ghost"
                disabled={Boolean(checkoutBlocked)}
                title={checkoutBlocked}
                aria-disabled={Boolean(checkoutBlocked)}
                onClick={() => void checkout("post_only")}
                data-testid="cashier-post-only"
              >
                فقط ثبت صورتحساب
              </Button>
            ) : null}
            {checkoutBlocked ? (
              <p className="basis-full text-xs text-[var(--ds-text-muted)]" data-testid="cashier-disabled-hint">
                {checkoutBlocked}
              </p>
            ) : null}
          </div>
            );
          })()}
        </div>
      ) : null}

      </div> : null}
      {!summaryOnly && error ? <Alert testId="cashier-error">{error}</Alert> : null}
      {checkoutComplete && result ? (
        <div className="space-y-3" data-testid="cashier-result">
          <div className="rounded-[var(--ds-radius-md)] border border-[var(--ds-border)] p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone="ok">ثبت شد</StatusBadge>
              <span className="tabular-nums">شماره: {result.invoice_number ?? result.id}</span>
            </div>
            <p className="mt-1 text-[var(--ds-text-muted)]">
              وضعیت مالی: {financialStatusFa(result.financial_status)} · مانده:{" "}
              {formatToman(result.outstanding)} تومان
            </p>
          </div>
          {can(P.financeInvoiceView) ? (
            <PrintActions
              invoices={[
                {
                  invoiceId: result.id,
                  invoiceNumber: result.invoice_number ?? result.id,
                  patientDisplay: resultPatientDisplay,
                  jalaliDate: tehranTodayJalaliLabel(),
                  lines: resultLines,
                  discountIrr: resultDiscountIrr || undefined,
                  totalPayableIrr: result.patient_payable_total,
                  paidIrr: result.received_irr ?? result.allocated_total,
                  methodLabel:
                    resultPayMethod === "CASH"
                      ? "نقدی"
                      : resultPayMethod === "POS"
                        ? "کارتخوان"
                        : resultPayMethod === "MANUAL_CARD_TRANSFER" ? "کارت‌به‌کارت (ثبت دستی)" : "بدون دریافت",
                  financialStatus: financialStatusFa(result.financial_status),
                },
              ]}
            />
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
