"use client";

import { createPortal } from "react-dom";
import { useLayoutEffect, useRef, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { Icon } from "@/components/ui/Icon";
import { Button } from "@/components/ui/Button";
import { PostedInvoice } from "./PostedInvoice";
import {useToast} from "@/components/feedback/Toast";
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

import { P } from "@/lib/permissions";
import { useSession } from "@/components/session/SessionProvider";
import type {Slip} from "@/features/print/StationSettings";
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
  onConfirmReview?: (post?:boolean) => void;
  autoPost?:boolean;
  onPostStarted?:()=>void;
  resourceNames?: Map<string, string>;
  onClearCart?: () => void;
  onReview?: () => void;
  reviewDisabled?: boolean;
  onAddPatient?: () => void;
  onNext?:()=>void;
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
  autoPost,onPostStarted,
  onClearCart,
  onReview,
  onReset,
  onAddPatient,
  footer,
  feedback,
  locked,
  reviewDisabled,
  onBusyChange,
  onClose,onNext,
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
  const toast=useToast();
  const [posted,showPosted]=useState(false);
  const [preview,setPreview]=useState<Slip|null>(null);
  const [printing,setPrinting]=useState(false);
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
    if(lines.length&&result)setResult(null);
    setPayment(empty);
    setError("");
  }
  if (seen !== patientId) {
    setMenu(false);showPosted(false);setPreview(null);
    setSeen(patientId);
    setResult(null);
    setPrintAfter(false);
  }
  const split = calculatePayment(payment, totals.payable);
  const services = lines.filter((l) => !l.product);
  const across = new Set(services.map((l) => l.departmentId).filter(Boolean)).size > 1;
  const unbooked = services.some((l) => !l.appointmentId);
  const blocked = !!(
    busy || locked ||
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
        ? "ثبت با پرداخت جزئی"
        : "ثبت و تسویه"
      : split.credit
        ? "ثبت با اعتبار"
        : "ثبت بدون پرداخت";
  async function checkout(withPayment: boolean) {
    if (!canPost || !reviewOnly || unbooked || lock.current || !patientId || blocked) return;
    const pay = withPayment && canPay;
    const advance = pay && split.advance > 0;
    const body = {
      patient_id: patientId,
      post: true,
      complete_today:can(P.appointmentsComplete),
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
                allow_shortfall: l.product.tracked===false || Number(l.quantity)>Number(l.product.available),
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
  // Only an explicit final click may chain booking and posting. Never retry a failed charge automatically.
  const consumed=useRef(false);
  useLayoutEffect(()=>{
    if(!autoPost){consumed.current=false;return;}
    if(consumed.current||unbooked||blocked||!reviewOnly)return;
    consumed.current=true;
    onPostStarted?.();
    void checkout(true);
  });
  async function printSheet(title:string,items:{label:string;amount:number;discount?:number}[],cut:number,due:number,paid?:number,date?:string,name?:string,hints?:string[],invoiceNumber?:string){
    const money=(n:number)=>formatToman(n)+" تومان";
    const rows:Slip=[
      [title,date??new Intl.DateTimeFormat("fa-IR-u-nu-latn",{timeZone:"Asia/Tehran"}).format(new Date())],
      ["مراجعه‌کننده",name??(patient?.first_name+" "+patient?.last_name)],
    ];
    if(invoiceNumber)rows.push(["شماره فیش",invoiceNumber]);
    if(patient?.dossier_number)rows.push(["شماره پرونده",patient.dossier_number]);
    for(const item of items){
      rows.push([item.label,money(item.amount)]);
      if(item.discount)rows.push(["تخفیف این ردیف",money(item.discount)]);
    }
    if(cut) rows.push(["مجموع تخفیف",money(cut)]);
    rows.push(["قابل پرداخت",money(due)]);
    if(paid!==undefined)rows.push(["دریافتی",money(paid)],["مانده",money(Math.max(0,due-paid))]);
    for(const hint of hints??[])if(hint)rows.push(["دوره درمان",hint]);
    if(!window.astraPrinter){setPreview(rows);return;}
    setPrinting(true);
    try {
      await window.astraPrinter.print(rows);
      toast.notify("ok","فیش به صف چاپ ارسال شد",{dedupeKey:"station-receipt",pageOrigin:true});
    }catch{toast.failure("ارسال چاپ تأیید نشد. چاپگر این ایستگاه و صف چاپ را بررسی کنید.");}
    finally{setPrinting(false);}
  }
  const printLock=useRef(false);
  async function printFinal(id:string){
    if(printLock.current)return;
    printLock.current=true;
    setPrinting(true);
    try{await fetchAndPrint(id);}
    finally{printLock.current=false;setPrinting(false);}
  }
  async function fetchAndPrint(id: string) {
    const response = await apiJson<{
      invoice_number: string;
      jalali_date:string; patient_display:string;course_session_hint:string;next_suggested_hint:string;
      lines: { description: string; amount_irr: number;discount_irr:number }[];
      discount_irr: number;
      total_payable_irr: number;
      paid_irr: number;
    }>(`/api/v1/finance/invoices/${id}/print-snapshot`);
    if (!mounted.current) return;
    if (!response.ok) {
      toast.failure("ثبت انجام شد. دریافت نسخه چاپی ناموفق بود.");
      return;
    }
    const snap = response.data;
    await printSheet(
      "صورتحساب",
      snap.lines.map((l) => ({ label: l.description, amount: l.amount_irr,discount:l.discount_irr })),
      snap.discount_irr,
      snap.total_payable_irr,
      snap.paid_irr,snap.jalali_date,snap.patient_display,[snap.course_session_hint,snap.next_suggested_hint],snap.invoice_number,
    );
  }
  const summary = (
    <div className="visit-summary">
      <div>
        <span>جمع خدمات و اقلام</span>
        <span className="visit-money"><b data-testid="invoice-total">{formatToman(totals.gross)}</b> <small>تومان</small></span>
      </div>
      <div>
        <span>تخفیف ردیف‌ها</span>
        <span className="visit-money"><b>{formatToman(totals.lineCut)}</b> <small>تومان</small></span>
      </div>
      {!!totals.globalCut && (
        <div>
          <span>تخفیف فاکتور</span>
          <span className="visit-money"><b>{formatToman(totals.globalCut)}</b> <small>تومان</small></span>
        </div>
      )}
      <div className="visit-total">
        <span>قابل پرداخت</span>
        <span>
          {!!totals.globalCut && <del>{formatToman(totals.gross - totals.lineCut)}</del>}{" "}
          <span className="visit-money"><b data-testid="cashier-payable">{formatToman(totals.payable)}</b> <small>تومان</small></span>
        </span>
      </div>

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
              مبلغ فاکتور <strong>{formatToman(totals.payable)} <small>تومان</small></strong>
            </div>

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
      <div className="visit-pay-row"><b data-testid="invoice-patient">{patient?.first_name} {patient?.last_name}</b><span>{lines.length} ردیف</span></div>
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
      {error&&!unbooked&&services.length>0&&<p role="status">نوبت‌ها ثبت شده‌اند. وضعیت فاکتور را بررسی کنید و نوبت جدید نسازید.</p>}
      {unbooked&&!lines.some(l=>l.product)&&!split.received&&!split.credit&&<details className="booking-only">
        <summary data-testid="desk-booking-options">رزرو بدون فاکتور</summary>
        <p>فقط زمان نوبت رزرو می‌شود. برای بیمار بدهی ثبت نمی‌شود.</p>
        <Button variant="subtle" disabled={blocked} onClick={()=>onConfirmReview?.(false)} data-testid="desk-review-confirm">تأیید رزرو بدون فاکتور</Button>
      </details>}
      {canPost && can(P.financeInvoiceView) && typeof window!=="undefined" && window.astraPrinter && <label className="flex gap-2 items-center"><input type="checkbox" checked={printAfter} onChange={e=>setPrintAfter(e.target.checked)}/>چاپ خودکار فیش پس از ثبت</label>}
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
      <header className={done?"desk-cart-heading bill-saved":"desk-cart-heading"}>
        <h2 className="ds-section-title">
          <Icon name={done?"success":"wallet"} /> {done ? "صورتحساب ثبت شد" : "صورتحساب"}
        </h2>

        {(summaryOnly || reviewOnly) && !done && (
          <span className="visit-pill" data-state={!lines.length?"empty":!split.remaining?"full":split.received||split.credit?"partial":"none"}>
            {!lines.length?"بدون ردیف":!totals.payable?"بدون هزینه":!split.remaining?"آماده تسویه":split.received||split.credit?"پرداخت بخشی":"بدون دریافت"}
          </span>
        )}
      </header>
      {(summaryOnly || reviewOnly) && !done && (
        <>
          {summary}
          <div className="visit-balance">
            <div>
              مبلغ واردشده <span className="visit-money"><b data-testid="visit-ready">{formatToman(split.received + split.credit)}</b> <small>تومان</small></span>
            </div>
            <div>
              مانده پس از ثبت <span className="visit-money"><strong data-testid="visit-balance">{formatToman(split.remaining)}</strong> <small>تومان</small></span>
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
                    side="top" align="end" className="desk-more-menu"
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
                    disabled={!lines.length || locked || printing}
                    data-testid="print-estimate"
                    onClick={() =>
                      printSheet(
                        "پیش‌فاکتور · فاقد اعتبار پرداخت",
                        lines.map((l,i) => ({
                          label: l.serviceName + (l.quantity ? " × " + l.quantity : ""),
                          amount: l.priceIrr-totals.cuts[i],discount:totals.cuts[i],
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
          if (!locked && !busy) onClose();
        }}
        size={groupReview ? "lg" : "md"}
        headerActions={warning ? <VisitWarning /> : undefined}
        footer={
          <>
            <Button variant="ghost" disabled={locked||busy} onClick={onClose} data-testid="visit-save-payment">بازگشت به سبد</Button>
            {canPost && <Button disabled={blocked} onClick={()=>unbooked?onConfirmReview?.(true):void checkout(true)} data-testid="cashier-checkout">{canPay?label:"ثبت بدون پرداخت"}</Button>}
          </>
        }
      >
        {groupReview}
        <fieldset disabled={busy||locked} className="min-w-0">{content}</fieldset>
      </Dialog>
      {preview&&<Dialog title="پیش‌نمایش فیش" open onClose={()=>setPreview(null)} testId="receipt-preview">
        <p className="ds-hint">در مرورگر فقط پیش‌نمایش در دسترس است. برای چاپ مستقیم از برنامه ایستگاه AstraMed استفاده کنید.</p>
        <div className="receipt-slip"><h3>AstraMed</h3>{preview.map(([k,v],i)=><div key={i}><span>{k}</span><bdi>{v}</bdi></div>)}</div>
      </Dialog>}
      {done&&result&&<div className="bill-result" data-testid="cashier-result">
        <div role="status" data-tone={result.outstanding?(result.allocated_total?"partial":"unpaid"):"paid"}>
          {result.outstanding?(result.allocated_total?"بخشی از مبلغ دریافت شد":"پرداخت نشده"):"تسویه شد"}
          {result.outstanding>0&&<span>مانده {formatToman(result.outstanding)} تومان</span>}
        </div>
        {can(P.financeInvoiceView)&&<>
          <Button variant="ghost" icon="paymentCard" data-testid="reopen-invoice" onClick={()=>showPosted(true)}>برگشت به فاکتور</Button>
          <Button variant="subtle" icon="printer" disabled={printing} data-testid="print-receipt" onClick={()=>void printFinal(result.id)}>چاپ صورتحساب</Button>
          {posted&&<PostedInvoice id={result.id} number={result.invoice_number??result.id} canPay={can(P.financeReceiptRecord)}
            onClose={()=>showPosted(false)} onUpdate={(outstanding,allocated_total)=>setResult({...result,outstanding,allocated_total})}/>}
        </>}
        <Button onClick={onNext} disabled={printing} data-testid="next-admission">پذیرش بعدی</Button>
      </div>}
    </section>
  );
}
