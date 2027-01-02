"use client";

import { createPortal } from "react-dom";
import { useLayoutEffect, useRef, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { Icon } from "@/components/ui/Icon";
import { Button } from "@/components/ui/Button";
import { PostedInvoice } from "./PostedInvoice";
import {useToast} from "@/components/feedback/Toast";
import { apiJson } from "@/lib/api";
import {extractGroupLineConflicts} from "./desk-booking-api";
import type {OverlapConflict} from "@/lib/client";
import {slotBooking,chargeRows,distribute,productRows,requestKey,type DeskNote} from "./desk-group";
import type {CartPatientSlot} from "./multi-patient-cart";
import { Dialog } from "@/components/ui/Dialog";
import { deskTotals } from "./desk-amounts";
import { CheckoutNotes, DeskPayment, OverallDiscount, calculatePayment, empty } from "./DeskPayment";
import { EMPTY_DISCOUNT } from "./ReviewDiscounts";
import { CheckoutIntentStore } from "@/lib/checkout-intent";
import { appointmentIdForLine } from "./checkout-line-binding";
import { formatToman } from "@/lib/format/money";

import { P } from "@/lib/permissions";
import { useSession } from "@/components/session/SessionProvider";
import { buildSlip, combinedSlip, type ReceiptSnapshot, type ReceiptBrand } from "@/features/print/receiptSlip";
import { ReceiptPreview } from "@/features/print/ReceiptPreview";
import type {Slip} from "@/features/print/StationSettings";
import type { DeskDiscount } from "./ReviewDiscounts";
import type { DraftServiceLine, Patient } from "./types";
import type { BookedSummary } from "./useDeskBookingState";

type Props = {
  onClose: () => void;
  bookingError?: string | null;
  postedTarget:HTMLDivElement|null;
  slots:CartPatientSlot[];
  departmentNames?: Map<string, string>;
  summaryOnly?: boolean;
  reviewOnly?: boolean;
  discount: DeskDiscount;
  onDiscountChange: (value: DeskDiscount) => void;
  onConfirmReview?: (post?:boolean) => void;
  autoPost?:boolean;
  onPostStarted?:()=>void;
  resourceNames?: Map<string, string>;
  onReview?: () => void;
  reviewDisabled?: boolean;
  onAddPatient?: () => void;
  onNext?:()=>void;
  onNewInvoice:(slot:CartPatientSlot)=>void;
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
  draft,
  lastBooking,
  onCleared,
  summaryOnly,
  reviewOnly,
  discount,
  onDiscountChange,
  onConfirmReview,
  autoPost,onPostStarted,
  onReview,
  onAddPatient,
  footer,
  feedback,
  locked,
  reviewDisabled,
  onBusyChange,
  onClose,onNext,onNewInvoice,
  bookingError,
  slots,postedTarget,
}: Props) {
  const { can } = useSession();
  const canPost = can(P.financeInvoiceDraft) && can(P.financeInvoicePost);
  const canPay = canPost && can(P.financeReceiptRecord);
  const canDiscount = can(P.financeDiscount);
  const patientId = patient?.patient_profile_id;
  const group=slots.length>1;
  const ordered=[...slots].sort((a,b)=>a.patient.patient_profile_id.localeCompare(b.patient.patient_profile_id));
  const lines=ordered.flatMap(s=>chargeRows(s.lines));
  const keys=useRef(new Map<string,string>());
  const [notes,setNotes]=useState<Record<string,DeskNote>>({});
  const [saved,setSaved]=useState<{name:string;invoice:CheckoutResult;lines:DraftServiceLine[];slot:CartPatientSlot}[]>([]);
  const notesToKeep=Object.keys(notes).filter(id=>ordered.some(slot=>slot.patient.patient_profile_id===id&&slot.lines.some(l=>!l.product)));
  if(notesToKeep.length!==Object.keys(notes).length)setNotes(Object.fromEntries(notesToKeep.map(id=>[id,notes[id]])));
  const totals = deskTotals(lines, canDiscount ? discount : EMPTY_DISCOUNT);
  const [payment, setPayment] = useState(empty);
  const [result, setResult] = useState<CheckoutResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const toast=useToast();
  const [posted,showPosted]=useState<number|null>(null);
  const [preview,setPreview]=useState<Slip|null>(null);
  const [printing,setPrinting]=useState(false);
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
    if(lines.length&&result){setResult(null);showPosted(null);setSaved([]);}
    setPayment(empty);
    setError("");
  }
  if (seen !== patientId) {
    showPosted(null);setPreview(null);
    setSeen(patientId);
    setResult(null);
  }
  const split = calculatePayment(payment, totals.payable);
  const services = lines.filter((l) => !l.product);
  const parts=distribute(ordered,totals.cuts,split.payments);
  const across=ordered.some(s=>new Set(s.lines.map(l=>l.departmentId).filter(Boolean)).size>1);
  const unbooked = services.some((l) => !l.appointmentId);
  const blocked = !!(
    busy || locked ||
    !patientId ||
    !lines.length || parts.some(p=>!p.lines.length||p.lines.length>40) ||
    draft ||
    reviewDisabled ||
    split.remaining < 0 ||
    !Number.isSafeInteger(totals.gross) ||
    !Number.isSafeInteger(split.received)
  );
  const done = !!result && !lines.length && !draft;
  const label =
    split.received > 0
      ? split.remaining
        ? "ثبت با پرداخت جزئی"
        : "ثبت و تسویه"
      : split.credit
        ? "ثبت با اعتبار"
        : "ثبت بدون پرداخت";
  async function finish(items:typeof saved){
    setSaved(items);setNotes({});keys.current.clear();
    setResult(rollup(items));
    onCleared?.();
    if(window.astraPrinter&&can(P.financeInvoiceView)){
      try{
        const station=await window.astraPrinter.list();
        if(station.autoPrint&&station.name&&mounted.current)await printFinal(items.map(item=>item.invoice.id));
      }catch{toast.failure("صورتحساب ثبت شد. وضعیت چاپگر را بررسی کنید.");}
    }
  }
  function rollup(items:typeof saved){
    return {...items[0].invoice,outstanding:items.reduce((n,i)=>n+i.invoice.outstanding,0),
      allocated_total:items.reduce((n,i)=>n+i.invoice.allocated_total,0)};
  }
  async function checkoutGroup(){
    if(!group||!canPost||blocked||lock.current||!reviewOnly||split.advance||split.credit)return;
    lock.current=true;setBusy(true);onBusyChange?.(true);setError("");
    try{
      const patients=parts.map(part=>{
        const slot=part.slot;
        const id=slot.patient.patient_profile_id;
        const rows=chargeRows(slot.lines);
        return {patient_id:id,post:true,complete_today:can(P.appointmentsComplete),
          appointment_note:slot.lines.some(l=>!l.product)?notes[id]:undefined,
          lines:rows.flatMap((l,i)=>l.product?[]:[{appointment_id:l.appointmentId,service_id:l.serviceId,
            unit_price_irr:l.priceIrr,discount_amount:part.discounts[i]}]),
          products:productRows(rows,part.discounts),payments:canPay?part.payments:[]};
      });
      const ack:Record<string,OverlapConflict[]>={};
      const submit=()=>{
        const bookings=parts.flatMap(({slot})=>slotBooking(slot,ack)??[]);
        const body={patients,bookings};
        return apiJson<{invoices:Record<string,CheckoutResult>;bindings:Record<string,Record<string,string>>}>(
          "/api/v1/finance/desk-batch-checkout",{method:"POST",body,idempotencyKey:requestKey(keys.current,body),
            fallbackMessage:"نتیجه دریافت نشد. درخواست را بدون تغییر تکرار کنید."});
      };
      let response=await submit();
      while(mounted.current&&!response.ok){
        const conflicts=extractGroupLineConflicts(response.body);
        const ids=Object.keys(conflicts??{});
        if(!conflicts||!ids.length)break;
        if(ids.some(id=>ack[id])){
          setError("زمان نوبت‌های هم‌زمان بیماران این سبد را تغییر دهید. هیچ‌کدام ثبت نشدند.");
          return;
        }
        const details=parts.flatMap(({slot})=>slot.lines.flatMap(l=>[l,...(l.upcoming??[])].filter(v=>ids.includes(v.key))
          .map(v=>slot.patient.first_name+" "+slot.patient.last_name+" · "+l.serviceName+" · "+v.localStart.replace("T"," "))));
        if(!details.length||!window.confirm("تداخل نوبت\n"+details.join("\n")+"\nبا وجود تداخل ثبت شود؟"))return;
        Object.assign(ack,conflicts);
        response=await submit();
      }
      if(!mounted.current)return;
      if(!response.ok){setError(response.error==="cashier_shift_required"&&across?"برای دریافت وجه این بخش‌ها، شیفت صندوق مرکزی را در امور مالی باز کنید. ثبت بدون پرداخت هم ممکن است.":response.message);return;}
      const {invoices,bindings}=response.data;
      await finish(parts.map(({slot,lines})=>{
        const id=slot.patient.patient_profile_id;
        return {slot:{...slot,lines:[]},name:slot.patient.first_name+" "+slot.patient.last_name,
          lines:lines.map(l=>({...l,appointmentId:l.appointmentId??bindings[id]?.[l.key]})),invoice:invoices[id]};
      }));
    }catch{setError("نتیجه دریافت نشد. درخواست را بدون تغییر تکرار کنید.");}
    finally{lock.current=false;setBusy(false);onBusyChange?.(false);}
  }
  async function checkout(withPayment: boolean) {
    if (!canPost || !reviewOnly || unbooked || lock.current || !patientId || blocked) return;
    const pay = withPayment && canPay;
    const advance = pay && split.advance > 0;
    const body = {
      patient_id: patientId,
      appointment_note:services.length?notes[patientId]:undefined,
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
      products:productRows(lines,totals.cuts),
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
        setError(response.error==="cashier_shift_required"&&across?"برای دریافت وجه این بخش‌ها، شیفت صندوق مرکزی را در امور مالی باز کنید. ثبت بدون پرداخت هم ممکن است.":response.message);
        return;
      }
      intent.current.complete();
      await finish([{slot:{...ordered[0],lines:[]},name:patient?.first_name+" "+patient?.last_name,invoice:response.data,lines}]);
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
  async function printEstimate(){
    if(printLock.current)return;
    printLock.current=true; setPrinting(true);
    try{
      const response=await apiJson<ReceiptBrand>("/api/v1/desk-policy/receipt-brand");
      if(!response.ok){toast.failure(response.message);return;}
      const now=new Date();
      await sendSlip(buildSlip({...response.data, patient_display: group?ordered.map(s=>s.patient.first_name+" "+s.patient.last_name).join("، "):patient ? patient.first_name+" "+patient.last_name : "—",
        dossier_number:group?"گروهی":patient?.dossier_number, jalali_date:new Intl.DateTimeFormat("fa-IR-u-nu-latn",{timeZone:"Asia/Tehran"}).format(now),
        time:new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Tehran",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(now),
        date_label:"تاریخ پیش‌فاکتور", lines:lines.map((l,i)=>({description:group?parts.find(p=>p.lines.some(row=>row.key===l.key))?.slot.patient.first_name+" · "+l.serviceName:l.serviceName,gross_irr:l.priceIrr,discount_irr:totals.cuts[i],
          amount_irr:l.priceIrr-totals.cuts[i],quantity_scaled:l.quantity??1})), discount_irr:totals.totalCut,total_payable_irr:totals.payable}));
    }finally{printLock.current=false;setPrinting(false);}
  }
  async function sendSlip(rows:Slip){
    if(!window.astraPrinter){setPreview(rows);return;}
    setPrinting(true);
    try {
      await window.astraPrinter.print(rows);
      toast.notify("ok","فیش به صف چاپ ارسال شد",{dedupeKey:"station-receipt",pageOrigin:true});
    }catch{toast.failure("ارسال چاپ تأیید نشد. چاپگر این ایستگاه و صف چاپ را بررسی کنید.");}
    finally{setPrinting(false);}
  }
  const printLock=useRef(false);
  async function printFinal(ids:string[]){
    if(printLock.current)return;
    printLock.current=true;
    setPrinting(true);
    try{
      const snapshots:ReceiptSnapshot[]=[];
      for(const id of ids){
        const response=await apiJson<ReceiptSnapshot>("/api/v1/finance/invoices/"+id+"/print-snapshot");
        if(!response.ok){toast.failure("دریافت نسخه چاپی ناموفق بود.");return;}
        snapshots.push(response.data);
      }
      if(mounted.current)await sendSlip(combinedSlip(snapshots));
    }
    finally{printLock.current=false;setPrinting(false);}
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
        <div className="desk-review-tools">
        {services.length>0&&<CheckoutNotes patients={ordered.filter(s=>s.lines.some(l=>!l.product)).map(({patient:p})=>({id:p.patient_profile_id,name:p.first_name+" "+p.last_name}))}
           notes={notes} save={(id,note)=>setNotes(old=>{const next={...old};if(note)next[id]=note;else delete next[id];return next})}/>}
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
      </div>
      {parts.map(({slot,due,remaining})=><div key={slot.patient.patient_profile_id} className="visit-pay-row">
        <b data-testid="invoice-patient">{slot.patient.first_name} {slot.patient.last_name}</b>
        {group?<span>{formatToman(due)} تومان · مانده {formatToman(remaining)} تومان</span>:<span>{lines.length} ردیف</span>}
      </div>)}
      {group&&<small>تخفیف و دریافتی به نسبت سهم هر بیمار تقسیم می‌شوند.</small>}
      {across&&split.payments.some(p=>p.method==="POS"||p.method==="CASH")&&<p className="ds-hint" data-testid="cashier-shared-department-hint">وجه خدمات چند بخش در صندوق مرکزی ثبت می‌شود.</p>}
      {patientId && (
        <DeskPayment
          review={reviewOnly}
          patient={patientId}
          value={payment}
          onChange={setPayment}
          due={totals.payable}
          canPay={canPay}
          canCredit={!group && canPay && can(P.financeInvoiceView)}
          line={!group && services.length === 1 ? services[0] : undefined}
        />
      )}
      {error&&!unbooked&&services.length>0&&<p role="status">نوبت‌ها ثبت شده‌اند. وضعیت فاکتور را بررسی کنید و نوبت جدید نسازید.</p>}
      {!group&&unbooked&&!lines.some(l=>l.product)&&!split.received&&!split.credit&&<details className="booking-only">
        <summary data-testid="desk-booking-options">رزرو نوبت بدون ایجاد فاکتور</summary>
        <p>فقط زمان نوبت رزرو می‌شود. برای بیمار بدهی ثبت نمی‌شود.</p>
        <Button variant="subtle" disabled={blocked} onClick={()=>onConfirmReview?.(false)} data-testid="desk-review-confirm">ثبت نوبت بدون ایجاد بدهی</Button>
      </details>}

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
                    onClick={()=>void printEstimate()}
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
        size={group ? "lg" : "md"}
        footer={
          <>
            <Button variant="ghost" disabled={locked||busy} onClick={onClose} data-testid="visit-save-payment">بازگشت به سبد</Button>
            {canPost && <Button disabled={blocked} onClick={()=>group?void checkoutGroup():unbooked?onConfirmReview?.(true):void checkout(true)} data-testid="cashier-checkout">{canPay?label:"ثبت بدون پرداخت"}</Button>}
          </>
        }
      >

        <fieldset disabled={busy||locked} className="min-w-0">{content}</fieldset>
      </Dialog>
      {preview&&<Dialog title="پیش‌نمایش فیش" open onClose={()=>setPreview(null)} testId="receipt-preview">
        <p className="ds-hint">برای چاپ مستقیم، پنل را در برنامهٔ ویندوز پذیرش باز کنید. مرورگر فقط پیش‌نمایش را نشان می‌دهد.</p>
        <ReceiptPreview rows={preview}/>
      </Dialog>}
      {done&&result&&<div className="bill-result" data-testid="cashier-result">
        <div role="status" data-tone={result.outstanding?(result.allocated_total?"partial":"unpaid"):"paid"}>
          {result.outstanding?(result.allocated_total?"بخشی از مبلغ دریافت شد":"پرداخت نشده"):"تسویه شد"}
          {result.outstanding>0&&<span>مانده {formatToman(result.outstanding)} تومان</span>}
        </div>
        {can(P.financeInvoiceView)&&<>
          {saved.length>1&&<Button variant="subtle" icon="printer" disabled={printing} data-testid="print-group" onClick={()=>void printFinal(saved.map(i=>i.invoice.id))}>چاپ همه در یک فیش</Button>}
          {saved.length>1&&<Button onClick={onNext} disabled={printing} data-testid="next-admission">پذیرش بعدی</Button>}
          {saved.map(({name,invoice},index)=><div className="bill-actions" key={invoice.id}>
            {saved.length>1&&<b>{name}</b>}
            <Button variant="ghost" icon="paymentCard" data-testid="reopen-invoice" onClick={()=>showPosted(index)}>مشاهده و اصلاح فاکتور</Button>
            <Button variant="subtle" icon="printer" disabled={printing} data-testid="print-receipt" onClick={()=>void printFinal([invoice.id])}>چاپ صورتحساب</Button>
          </div>)}
          {postedTarget&&posted!==null&&saved[posted]&&createPortal(<PostedInvoice key={saved[posted].invoice.id} id={saved[posted].invoice.id}
            name={saved[posted].name} lines={saved[posted].lines} canPay={can(P.financeReceiptRecord)}
            onNewInvoice={()=>{
              const slot=saved[posted].slot;
              showPosted(null);setResult(null);setSaved([]);setPayment(empty);setError("");
              onNewInvoice(slot);
            }}
            onClose={()=>showPosted(null)} onUpdate={(outstanding,allocated_total)=>{
              const updated=saved.map((item,i)=>i===posted?{...item,invoice:{...item.invoice,outstanding,allocated_total}}:item);
              setSaved(updated);setResult(rollup(updated));
            }}/>,postedTarget)}
        </>}
        {(saved.length===1||!can(P.financeInvoiceView))&&<Button onClick={onNext} disabled={printing} data-testid="next-admission">پذیرش بعدی</Button>}
      </div>}
    </section>
  );
}
