"use client";

import { createPortal } from "react-dom";
import { useLayoutEffect, useRef, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { Icon } from "@/components/ui/Icon";
import { Button } from "@/components/ui/Button";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { apiJson } from "@/lib/api";
import { Popover } from "@/components/ui/Popover";
import { Dialog } from "@/components/ui/Dialog";
import { VisitWarning } from "./DeskLines";
import { deskTotals } from "./desk-amounts";
import { DeskPayment, OverallDiscount, calculatePayment, empty } from "./DeskPayment";
import { EMPTY_DISCOUNT } from "./ReviewDiscounts";
import { CheckoutIntentStore } from "@/lib/checkout-intent";
import { appointmentIdForLine } from "./checkout-line-binding";
import { formatToman } from "@/lib/format/money";
import { financialStatusFa } from "@/lib/format/operational-status";
import { P } from "@/lib/permissions";
import { useSession } from "@/components/session/SessionProvider";
import { PrintActions } from "@/features/print/PrintActions";
import type { DeskDiscount } from "./ReviewDiscounts";
import type { DraftServiceLine, Patient } from "./types";
import type { BookedSummary } from "./useDeskBookingState";

type Props = {
  onClose: () => void;
  bookingError?: string | null;
  groupReview?: React.ReactNode;
  departmentNames?: Map<string, string>;
  summaryOnly?: boolean;
  reviewOnly?: boolean;
  discount: DeskDiscount;
  onDiscountChange: (value: DeskDiscount) => void;
  onConfirmReview?: () => void;
  resourceNames?: Map<string, string>;
  onClearCart?: () => void;
  onReview?: () => void;
  reviewDisabled?: boolean;
  onAddPatient?: () => void;
  onReset?: () => void;
  feedback?: React.ReactNode;
  footer?: HTMLDivElement | null;
  locked?: boolean;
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

export function CashierPanel({
  patient,
  lines,
  draft,
  lastBooking,
  onCleared,
  summaryOnly,
  reviewOnly,
  discount,
  onDiscountChange,
  onConfirmReview,
  departmentNames,
  onClearCart,
  onReview,
  onReset,
  onAddPatient,
  footer,
  feedback,
  locked,
  reviewDisabled,
  onBusyChange,
  onClose,
  bookingError,
  groupReview,
}: Props) {
  const { can } = useSession();
  const menuAnchor = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const canPost = can(P.financeInvoiceDraft) && can(P.financeInvoicePost);
  const canPay = canPost && can(P.financeReceiptRecord);
  const canDiscount = can(P.financeDiscount);
  const patientId = patient?.patient_profile_id;
  const totals = deskTotals(lines, canDiscount ? discount : EMPTY_DISCOUNT);
  const [payment, setPayment] = useState(empty);
  const [result, setResult] = useState<CheckoutResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [printAfter, setPrintAfter] = useState(false);
  const [seen, setSeen] = useState(patientId);
  const intent = useRef(new CheckoutIntentStore());
  const lock = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const scope = JSON.stringify([
    patientId,
    lines.map((l) => [l.product?.id ?? l.serviceId, l.priceIrr, l.discountIrr, l.localStart, l.course]),
  ]);
  const [lastScope, setScope] = useState(scope);
  if (scope !== lastScope) {
    setScope(scope);
    setPayment(empty);
    setError("");
  }
  if (seen !== patientId) {
    setMenu(false);
    setSeen(patientId);
    setResult(null);
    setPrintAfter(false);
  }
  const split = calculatePayment(payment, totals.payable);
  const services = lines.filter((l) => !l.product);
  const across = new Set(services.map((l) => l.departmentId).filter(Boolean)).size > 1;
  const unbooked = services.some((l) => !l.appointmentId);
  const blocked = !!(
    busy ||
    !patientId ||
    !lines.length ||
    draft ||
    reviewDisabled ||
    split.remaining < 0 ||
    !Number.isSafeInteger(totals.gross) ||
    !Number.isSafeInteger(split.received)
  );
  const done = !!result && !lines.length && !draft;
  const warning = lines.some((l) => l.warning);
  const label =
    split.received > 0
      ? split.remaining
        ? "ثبت با مانده بدهی"
        : "ثبت و تسویه"
      : split.credit
        ? "ثبت با اعتبار"
        : "ثبت بدون پرداخت";
  async function checkout(withPayment: boolean) {
    if (!canPost || summaryOnly || reviewOnly || unbooked || lock.current || !patientId || blocked) return;
    const pay = withPayment && canPay;
    const advance = pay && split.advance > 0;
    const body = {
      patient_id: patientId,
      post: true,
      lines: lines.flatMap((l, i) =>
        l.product
          ? []
          : [
              {
                service_id: l.serviceId,
                appointment_id: appointmentIdForLine(l, lastBooking),
                unit_price_irr: l.priceIrr,
                discount_amount: totals.cuts[i],
              },
            ],
      ),
      products: lines.flatMap((l, i) =>
        l.product
          ? [
              {
                item_id: l.product.id,
                quantity: l.quantity,
                unit_price_irr: l.product.default_price_irr,
                discount_amount: totals.cuts[i],
              },
            ]
          : [],
      ),
      payments: pay && !advance ? split.payments : [],
      credit: pay && split.credit ? { receipt_id: payment.creditId, amount_irr: split.credit } : null,
      payment_amount_irr: advance ? split.received : null,
      payment_method: advance ? payment.method : null,
      accept_unapplied_credit: advance,
    };
    const idempotencyKey = intent.current.keyFor({
      checkoutPayload: JSON.stringify(body),
      patientId,
      lineServiceIds: services.map((l) => l.serviceId),
      lineAppointmentIds: body.lines.map((l) => l.appointment_id),
      discountFixed: totals.totalCut,
      discountBps: 0,
      payMethod: pay ? payment.method : "NONE",
      paymentAmountIrr: pay ? split.received : null,
      acceptCredit: advance,
      post: true,
    });
    lock.current = true;
    setBusy(true);
    onBusyChange?.(true);
    setError("");
    try {
      const response = await apiJson<CheckoutResult>("/api/v1/finance/desk-checkout", {
        method: "POST",
        body,
        idempotencyKey,
        fallbackMessage: "نتیجه دریافت نشد. برای پیگیری همین درخواست را بدون تغییر تکرار کنید.",
      });
      if (!mounted.current) return;
      if (!response.ok) {
        setError(response.message);
        return;
      }
      intent.current.complete();
      setResult(response.data);
      onCleared?.();
      if (printAfter && can(P.financeInvoiceView)) void printFinal(response.data.id);
    } finally {
      lock.current = false;
      setBusy(false);
      onBusyChange?.(false);
    }
  }
  function printSheet(
    title: string,
    items: { label: string; amount: number }[],
    cut: number,
    due: number,
    paid?: number,
  ) {
    const frame = document.createElement("iframe");
    frame.style.cssText = "position:fixed;width:0;height:0;border:0";
    document.body.appendChild(frame);
    const doc = frame.contentDocument!;
    doc.documentElement.dir = "rtl";
    doc.documentElement.lang = "fa";
    doc.title = title;
    doc.body.style.cssText = "font:15px/2 Tahoma,sans-serif;margin:24px";
    const add = (tag: string, text: string) => {
      const node = doc.createElement(tag);
      node.textContent = text;
      doc.body.appendChild(node);
    };
    add("h2", title);
    add("p", patient?.first_name + " " + patient?.last_name);
    for (const item of items) add("p", item.label + " — " + formatToman(item.amount) + " تومان");
    add("p", "تخفیف " + formatToman(cut) + " تومان");
    add("h3", "قابل پرداخت " + formatToman(due) + " تومان");
    if (paid !== undefined) add("p", "پرداخت‌شده " + formatToman(paid) + " تومان");
    const view = frame.contentWindow!;
    view.onafterprint = () => frame.remove();
    view.print();
    setTimeout(() => frame.remove(), 60000);
  }
  async function printFinal(id: string) {
    const response = await apiJson<{
      invoice_number: string;
      lines: { description: string; amount_irr: number }[];
      discount_irr: number;
      total_payable_irr: number;
      paid_irr: number;
    }>(`/api/v1/finance/invoices/${id}/print-snapshot`);
    if (!mounted.current) return;
    if (!response.ok) {
      setError("ثبت انجام شد. دریافت نسخه چاپی ناموفق بود.");
      return;
    }
    const snap = response.data;
    printSheet(
      "صورتحساب " + snap.invoice_number,
      snap.lines.map((l) => ({ label: l.description, amount: l.amount_irr })),
      snap.discount_irr,
      snap.total_payable_irr,
      snap.paid_irr,
    );
  }
  const summary = (
    <div className="visit-summary">
      <div>
        <span>جمع خدمات و اقلام</span>
        <b data-testid="invoice-total">{formatToman(totals.gross)}</b>
      </div>
      <div>
        <span>تخفیف ردیف‌ها</span>
        <b>{formatToman(totals.lineCut)}</b>
      </div>
      {!!totals.globalCut && (
        <div>
          <span>تخفیف کلی</span>
          <b>{formatToman(totals.globalCut)}</b>
        </div>
      )}
      <div className="visit-total">
        <span>قابل پرداخت</span>
        <span>
          {!!totals.globalCut && <del>{formatToman(totals.gross - totals.lineCut)}</del>}{" "}
          <b data-testid="cashier-payable">{formatToman(totals.payable)}</b>
        </span>
      </div>
      <small>مبالغ به تومان</small>
      {across && (
        <p className="ds-hint" data-testid="cashier-shared-department-hint">
          {unbooked
            ? "برای تسویهٔ مشترک، ابتدا گروه پذیرش را ثبت کنید."
            : "پرداخت نقدی یا کارت‌خوان این گروه به شیفت فعال صندوق مرکزی نیاز دارد."}
        </p>
      )}
    </div>
  );
  const content = (
    <div className={reviewOnly ? "visit-review" : "space-y-3 text-sm"}>
      <div className="visit-review-head">
        {reviewOnly && (
          <div className="visit-balance">
            <div>
              مانده قابل دریافت <strong data-testid="cashier-payable">{formatToman(totals.payable)}</strong>
            </div>
            <small>تومان</small>
          </div>
        )}
        {canDiscount && (
          <OverallDiscount
            value={discount}
            onChange={(d) => {
              onDiscountChange(d);
              setPayment(empty);
            }}
            limit={totals.gross - totals.lineCut}
          />
        )}
      </div>
      <details className="visit-review-lines" open={!reviewOnly || undefined}>
        <summary>
          <span data-testid="invoice-patient">
            {patient?.first_name} {patient?.last_name}
          </span>{" "}
          · {lines.length} ردیف · جزئیات صورتحساب
        </summary>
        <ul data-testid="invoice-lines">
          {lines.map((l) => (
            <li className="visit-pay-row" key={l.key} data-testid="invoice-line">
              <span>
                {l.serviceName} {l.product && " × " + l.quantity} {departmentNames?.get(l.departmentId ?? "")}
                <small>
                  {l.courseLabel}{" "}
                  {l.upcoming?.length
                    ? " · " + l.upcoming.length + " نوبت آینده بدون هزینه در این صورتحساب"
                    : ""}{" "}
                  {l.confirmVisit ? " · انجام‌شده امروز" : l.product ? "" : " · رزرو"}
                </small>
              </span>
              <b>{formatToman(l.priceIrr - (l.discountIrr ?? 0))}</b>
            </li>
          ))}
        </ul>
      </details>
      {!reviewOnly && summary}
      {reviewOnly && across && (
        <p className="ds-hint">پرداخت مشترک این بخش‌ها به شیفت فعال صندوق مرکزی نیاز دارد.</p>
      )}
      {patientId && (
        <DeskPayment
          review={reviewOnly}
          patient={patientId}
          value={payment}
          onChange={setPayment}
          due={totals.payable}
          canPay={canPay}
          canCredit={canPay && can(P.financeInvoiceView)}
          line={services.length === 1 ? services[0] : undefined}
        />
      )}
      {reviewOnly && unbooked && (
        <p className="ds-hint">با تأیید، نوبت‌ها قطعی می‌شوند. ثبت مالی تأیید جداگانه دارد.</p>
      )}
      {bookingError && <Alert>{bookingError}</Alert>}
      {error && <Alert testId="cashier-error">{error}</Alert>}
    </div>
  );
  return (
    <section
      className="ds-card desk-cart-card space-y-3"
      data-testid="cashier-panel"
      aria-label="صندوق پذیرش"
    >
      <header className="desk-cart-heading">
        <h2 className="ds-section-title">
          <Icon name="wallet" /> {done ? "صورتحساب ثبت شد" : "صورتحساب"}
        </h2>
        {warning && !summaryOnly && <VisitWarning />}
        {summaryOnly && (
          <span className="visit-pill">
            {split.received || split.credit ? "در انتظار ثبت" : "پرداخت نشده"}
          </span>
        )}
      </header>
      {summaryOnly && (
        <>
          {summary}
          <div className="visit-balance">
            <div>
              پرداخت آماده ثبت <b data-testid="visit-ready">{formatToman(split.received + split.credit)}</b>
            </div>
            <div>
              مانده <strong data-testid="visit-balance">{formatToman(split.remaining)}</strong>
            </div>
          </div>
          <Button
            icon="paymentCard"
            className="w-full"
            onClick={onReview}
            disabled={blocked}
            data-testid="desk-goto-review"
          >
            ثبت نحوه پرداخت
          </Button>
          {footer &&
            createPortal(
              <>
                <div className="visit-footer-info">
                  <span>
                    مانده <b>{formatToman(split.remaining)}</b> تومان
                  </span>
                  {feedback}
                </div>
                <div className="visit-footer-controls">
                  <Button
                    variant="ghost"
                    icon="more"
                    ref={menuAnchor}
                    onClick={() => setMenu(!menu)}
                    aria-label="عملیات بیشتر پذیرش"
                    aria-expanded={menu}
                    aria-haspopup="dialog"
                    data-testid="visit-actions"
                    disabled={locked}
                  />
                  <Popover
                    open={menu}
                    side="top"
                    label="عملیات بیشتر پذیرش"
                    anchorRef={menuAnchor}
                    onClose={() => setMenu(false)}
                  >
                    <div className="grid gap-1">
                      {!!lines.length && (
                        <Button
                          variant="ghost"
                          icon="trash"
                          onClick={() => {
                            setMenu(false);
                            onClearCart?.();
                          }}
                          disabled={locked || !onClearCart}
                          data-testid="desk-clear-cart"
                        >
                          پاک کردن سبد
                        </Button>
                      )}
                      <Button
                        variant="danger"
                        icon="trash"
                        disabled={locked}
                        onClick={() => {
                          setMenu(false);
                          onReset?.();
                        }}
                        data-testid="desk-reset"
                      >
                        پاک کردن پذیرش
                      </Button>
                    </div>
                  </Popover>
                  {onAddPatient && (
                    <Button
                      variant="ghost"
                      icon="patients"
                      onClick={onAddPatient}
                      disabled={locked}
                      data-testid="desk-add-multi-patient"
                    >
                      افزودن بیمار دیگر
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    icon="printer"
                    disabled={!lines.length || locked}
                    data-testid="print-estimate"
                    onClick={() =>
                      printSheet(
                        "پیش‌فاکتور · فاقد اعتبار پرداخت",
                        lines.map((l) => ({
                          label: l.serviceName + (l.quantity ? " × " + l.quantity : ""),
                          amount: l.priceIrr,
                        })),
                        totals.totalCut,
                        totals.payable,
                      )
                    }
                  >
                    چاپ پیش‌فاکتور
                  </Button>
                  <Button
                    disabled={blocked || locked}
                    onClick={onReview}
                    data-testid="visit-review"
                    title="بازبینی قبل از ثبت"
                  >
                    {canPay ? label : "ثبت بدون پرداخت"}
                  </Button>
                </div>
              </>,
              footer,
            )}
        </>
      )}
      <Dialog
        title="ثبت نحوه پرداخت"
        testId="visit-review-dialog"
        open={!!reviewOnly}
        onClose={() => {
          if (!reviewDisabled) onClose();
        }}
        size={groupReview ? "lg" : "md"}
        headerActions={warning ? <VisitWarning /> : undefined}
        footer={
          <>
            <Button variant="ghost" disabled={blocked} onClick={onClose} data-testid="visit-save-payment">
              ذخیره نحوه پرداخت
            </Button>
            <Button disabled={blocked} onClick={onConfirmReview} data-testid="desk-review-confirm">
              {unbooked ? "تأیید نوبت‌ها و ادامه" : "ادامه به ثبت مالی"}
            </Button>
          </>
        }
      >
        {groupReview}
        {content}
      </Dialog>
      {!summaryOnly && !reviewOnly && !done && (
        <>
          {content}
          {canPost ? (
            <div className="space-y-3">
              {can(P.financeInvoiceView) && (
                <label className="flex gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={printAfter}
                    onChange={(e) => setPrintAfter(e.target.checked)}
                  />
                  ثبت و چاپ صورتحساب
                </label>
              )}
              <div className="flex gap-2 flex-wrap">
                <Button
                  disabled={blocked || unbooked}
                  onClick={() => void checkout(true)}
                  data-testid="cashier-checkout"
                >
                  {canPay ? label : "ثبت بدون پرداخت"}
                </Button>
                {canPay && !!(split.received || split.credit) && (
                  <Button
                    variant="ghost"
                    disabled={blocked || unbooked}
                    onClick={() => void checkout(false)}
                    data-testid="cashier-post-only"
                  >
                    ثبت بدون پرداخت
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <p>برای ثبت صورتحساب دسترسی صندوق لازم است.</p>
          )}
        </>
      )}
      {done && result && (
        <div className="space-y-3" data-testid="cashier-result">
          <StatusBadge tone="ok">ثبت شد</StatusBadge> شماره {result.invoice_number ?? result.id}
          <p>
            {financialStatusFa(result.financial_status)} · مانده {formatToman(result.outstanding)} تومان
          </p>
          {error && <Alert>{error}</Alert>}
          {can(P.financeInvoiceView) && (
            <>
              <Button onClick={() => void printFinal(result.id)}>چاپ صورتحساب</Button>
              <PrintActions
                invoices={[{ invoiceId: result.id, invoiceNumber: result.invoice_number ?? result.id }]}
              />
            </>
          )}
        </div>
      )}
    </section>
  );
}
