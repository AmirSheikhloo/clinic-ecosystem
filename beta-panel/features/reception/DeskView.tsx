"use client";

import { useEffect, useRef, useState } from "react";
import {DeskLines,Products} from "./DeskLines";
import {SegmentedControl} from "@/components/forms/SegmentedControl";
import { useToast } from "@/components/feedback/Toast";
import { Alert } from "@/components/feedback/Alert";
import { Icon } from "@/components/ui/Icon";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Skeleton } from "@/components/ui/Skeleton";
import { PageHeader } from "@/components/ui/PageHeader";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Button } from "@/components/ui/Button";
import { FEATURE_FLAGS } from "@/lib/feature-flags";
import { useSession } from "@/components/session/SessionProvider";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { BookingConfirmation } from "./BookingConfirmation";
import { DeskSettings } from "@/features/catalog/DeskSettings";
import { VisitFollowups } from "./DeskCoursePicker";
import { BookingForm } from "./BookingForm";
import { OverlapDialog } from "./OverlapDialog";
import { PatientPicker, SelectedSummary } from "./PatientPicker";
import { CashierPanel } from "./CashierPanel";
import { PatientQuickRegister } from "./PatientQuickRegister";
import { MultiPatientCartPanel } from "./MultiPatientCartPanel";
import {
  removePatientSlot,
  upsertPatientSlot,
  type CartPatientSlot,
} from "./multi-patient-cart";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useReceptionDesk } from "./useReceptionDesk";
import type { DraftServiceLine, SaleProduct } from "./types";
import { ConsumableEditor, stockPlanFromDraft, type StockCatalog, type StockDraft } from "./ConsumableEditor";
import { EMPTY_DISCOUNT, type DeskDiscount } from "./ReviewDiscounts";

type DeskStage = 1 | 2 | 3;

function StageRail({
  stage,
  patientDone,
  linesCount,
  onJump,
}: {
  stage: DeskStage;
  patientDone: boolean;
  linesCount: number;
  onJump: (s: DeskStage) => void;
}) {
  const steps: Array<{ id: DeskStage; title: string; enabled: boolean; disabledTitle?: string }> = [
    { id: 1, title: "شناسایی بیمار", enabled: true },
    {
      id: 2,
      title: "خدمت و نوبت",
      enabled: patientDone,
      disabledTitle: "ابتدا بیمار را شناسایی یا ثبت کنید",
    },
    {
      id: 3,
      title: "صورتحساب و پرداخت",
      enabled: patientDone && (linesCount > 0 || stage >= 3),
      disabledTitle: !patientDone
        ? "ابتدا بیمار را شناسایی یا ثبت کنید"
        : "حداقل یک خدمت در صف صورتحساب لازم است",
    },
  ];
  return (
    <nav className="desk-progress" aria-label="مراحل پذیرش" data-testid="desk-stage-rail">
      {steps.map((step) => {
        const active = stage === step.id;
        const done = step.id === 1 ? patientDone : step.id === 2 ? stage >= 3 : false;
        return (
          <button
            key={step.id}
            type="button"
            disabled={!step.enabled}
            title={!step.enabled ? step.disabledTitle : undefined}
            aria-current={active ? "step" : undefined}
            className="desk-progress-step" data-active={active} data-done={done}
            onClick={() => onJump(step.id)}
            data-testid={`desk-stage-${step.id}`}
          >
            <span className="desk-progress-dot">{done ? <Icon name="check" size="sm" /> : step.id}</span>
            <span>{step.title}</span>
          </button>
        );
      })}
    </nav>
  );
}

function ReturnTop(){
  const [shown,setShown]=useState(false);
  const target=useRef<HTMLElement|null>(null);
  useEffect(()=>{
    function scroll(e:Event){
      const el=e.target===document?document.scrollingElement:e.target;
      if(!(el instanceof HTMLElement)||!el.querySelector(".visit-desk"))return;
      target.current=el;
      setShown(el.scrollTop>Math.max(320,innerHeight*.6));
    }
    document.addEventListener("scroll",scroll,true);
    return ()=>document.removeEventListener("scroll",scroll,true);
  },[]);
  return shown?<Button className="visit-top" aria-label="اسکرول به بالا" data-tip="اسکرول به بالا" onClick={()=>target.current?.scrollTo({top:0,behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth"})}>↑</Button>:null;
}

export function DeskView() {
  const desk = useReceptionDesk();
  const router = useRouter();
  const [mode,setMode]=useState<"service"|"product">("service");
  const [postedTarget,setPostedTarget]=useState<HTMLDivElement|null>(null);
  const [cashierBusy, setCashierBusy] = useState(false);
  const [discounts, setDiscounts] = useState<Record<string, DeskDiscount>>({});
  const { can, status } = useSession();
  const departments = useApiQuery<{items: {id:string;department_name:string;is_active:boolean}[]}>(
    status === "ready" && (can(P.departmentsView) || can(P.departmentsManage)) ? "/api/v1/ops/departments" : null,
    "بارگذاری بخش‌ها ناموفق بود",
  );
  const activeDepartments = departments.data?.items.filter(dept => dept.is_active) ?? [];
  const searchInput = useRef<HTMLInputElement | null>(null);
  const [stage, setStage] = useState<DeskStage>(1);
  const toast = useToast();
  const booking = stage === 2 || stage === 3;
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const { message, setMessage, lastBooking } = desk;
  useEffect(() => {
    if (!booking || !message || lastBooking) return;
    const timer = window.setTimeout(() => setMessage(null), 4200);
    return () => window.clearTimeout(timer);
  }, [booking, message, setMessage, lastBooking]);
  useEffect(()=>{
    if(stage===1 && desk.error) toast.notify("danger",desk.error,{dedupeKey:"desk-identification-error",pageOrigin:true});
    else toast.resolve("desk-identification-error");
  },[stage,desk.error,toast]);
  const [policyRevision, setPolicyRevision] = useState(0);
  const [bookingFormRevision,setBookingFormRevision]=useState(0);
  const [stockOverride, setStockOverride] = useState<{key:string; draft:StockDraft} | null>(null);
  const [bookingTimeEdited,setBookingTimeEdited]=useState(false);
  const [showRegistration, setShowRegistration] = useState(false);
  const [resetConfirm, setResetConfirm] = useState(false);
  const [pendingAction,setPendingAction] = useState<{title:string;message:string;confirmLabel:string;run:()=>void} | null>(null);
  const [editingLineKey,setEditingLineKey] = useState<string | null>(null);
  const canRegister = can(P.patientsRegister);
  const insurers = useApiQuery<{items:{id:string;insurer_name:string}[]}>(
    status === "ready" && showRegistration && canRegister ? "/api/v1/ops/insurance/registration-options" : null,
    "بارگذاری بیمه‌ها ناموفق بود",
  );
  const [registrationKey, setRegistrationKey] = useState<string | null>(null);
  const [insuranceCode, setInsuranceCode] = useState("NONE");
  const [preferredPractitionerId, setPreferredPractitionerId] = useState("");
  const bookingPractitioner = preferredPractitionerId || desk.resources.find(r=>r.resource_type==="PRACTITIONER" && desk.selectedResourceIds.includes(r.id))?.id || "";
  const bookingDepartments = useApiQuery<{items:{id:string;department_name:string}[]}>(stage===2 && desk.serviceId && !desk.waitlistEntryId
    ? `/api/v1/catalog/reception-departments?service_id=${encodeURIComponent(desk.serviceId)}${bookingPractitioner ? "&practitioner_id="+encodeURIComponent(bookingPractitioner) : ""}` : null, "بارگذاری بخش‌های مجاز خدمت ناموفق بود");
  const serviceDepartments = bookingDepartments.data?.items ?? [];
  const departmentBlocked = !!desk.serviceId && !!desk.departmentId && !desk.waitlistEntryId && (bookingDepartments.loading || bookingDepartments.refreshing || !!bookingDepartments.error || !serviceDepartments.some(dept=>dept.id===desk.departmentId));
  const [cartSlots, setCartSlots] = useState<CartPatientSlot[]>([]);

  const [autoPost,setAutoPost]=useState(false);
  const [reviewRequested,setReviewRequested] = useState(false);
  const patientId = desk.selectedPatient?.patient_profile_id ?? null;
  const [seenPatientId, setSeenPatientId] = useState(patientId);
  const stockKey = JSON.stringify([patientId,desk.serviceId,bookingFormRevision]);
  const stockQuery = new URLSearchParams({service_id:desk.serviceId});
  for (const id of desk.selectedResourceIds) stockQuery.append("resource_ids",id);
  if (desk.departmentId) stockQuery.set("department_id",desk.departmentId);
  const stockActive = stage===2 && !!desk.serviceId && !desk.waitlistEntryId && desk.requirementsReady
    && desk.selectionCheck.ok && desk.selectedResourceIds.length>0 && !departmentBlocked;
  const stock = useApiQuery<StockCatalog>(stockActive ? "/api/v1/appointments/reception-consumables?"+stockQuery.toString() : null,
    "بارگذاری اقلام مصرفی ناموفق بود");
  const stockDraft = stockOverride?.key===stockKey ? stockOverride.draft : undefined;
  const stockPlan = stock.data?.enabled ? stockPlanFromDraft(stock.data,stockDraft) : undefined;
  const needsPrices=!!stockPlan?.items.some(i=>stock.data?.items.some(item=>item.item_id===i.item_id&&item.quantity_scale===0));
  const prices=useApiQuery<{items:SaleProduct[]}>(needsPrices?"/api/v1/finance/desk-products":null,"دریافت تعرفه اقلام همراه ناموفق بود");
  const stockReady = !!desk.waitlistEntryId || (stockActive && !!stock.data && !stock.error && !stock.refreshing
    && (!stock.data.enabled || stockPlan!==null) && (!needsPrices||!!prices.data&&!prices.error&&!prices.refreshing));
  const [preserveInsuranceFor, setPreserveInsuranceFor] = useState<string | null>(null);

  // Patient-scoped state must be synchronized before the new patient's checkout can render.
  if (seenPatientId !== patientId) {
    setMode("service");
    setAutoPost(false);
    setEditingLineKey(null);
    setShowRegistration(false);
    setRegistrationKey(null);
    if (!patientId) {
      setStage(1);
      setInsuranceCode("NONE");
      setPreferredPractitionerId("");
    } else if (seenPatientId) {
      if (preserveInsuranceFor !== patientId) setInsuranceCode("NONE");
      setPreferredPractitionerId("");
      setStage(s=>s===3 ? 3 : 2);
    } else {
      setStage((s) => (s === 1 ? 2 : s));
    }
    // Restore an inactive cart only when the selected identity changes, including
    // automatic exact-ID lookup. The draft hook belongs to this same component.
    const saved = patientId ? cartSlots.find(slot => slot.patient.patient_profile_id === patientId) : undefined;
    if (saved && patientId) {
      desk.restoreDraftLines(patientId, saved.lines);
      setCartSlots(previous => removePatientSlot(previous, patientId));
      setInsuranceCode(saved.insuranceCode);
    }
    setReviewRequested(false);
    setPreserveInsuranceFor(null);
    setSeenPatientId(patientId);
  }

  useEffect(() => {
    if (stage !== 1 || patientId || !canRegister || showRegistration || !desk.patientSearched || desk.patients.length || desk.searchMode === "name") return;
    const key = JSON.stringify([desk.searchMode, desk.query, desk.departmentId]);
    if (key !== registrationKey) openRegistration();
    // The search key is the identity of the form; do not reset fields on unrelated renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, patientId, canRegister, showRegistration, desk.patientSearched, desk.patients.length, desk.searchMode, desk.query, desk.departmentId, registrationKey]);

  useEffect(() => {
    if (!desk.ready || stage !== 1 || patientId) return;
    if (showRegistration) document.querySelector<HTMLInputElement>('[data-testid="patient-first-name"]')?.focus();
    else searchInput.current?.focus();
  }, [desk.ready, stage, showRegistration, patientId, desk.searchMode]);

  // Review is a state transition driven by the current booking result, not an
  // external-system effect. Do not advance while an overlap awaits confirmation.
  if (reviewRequested && !desk.submitting && !desk.pendingConflicts) {
    if (desk.draftLines.length && desk.draftLines.every(line => !!line.appointmentId || !!line.product)) {
      setReviewRequested(false);
      if(!autoPost)setStage(2);
    } else if (desk.error) {
      setAutoPost(false);setReviewRequested(false);
    }
  }

  if (desk.bootError) {
    return (
      <Alert tone="danger" testId="desk-boot-error">
        {desk.bootError}
      </Alert>
    );
  }

  if (!desk.ready) {
    return (
      <div className="space-y-4" aria-busy="true" aria-label="در حال آماده‌سازی میز پذیرش">
        <Skeleton className="h-8 w-48" />
        <div className="grid gap-6 lg:grid-cols-[65fr_35fr]">
          <Skeleton className="h-72" />
          <Skeleton className="h-72" />
        </div>
      </div>
    );
  }

  function clearPatientContext() {
    if (desk.submitting || desk.registering || cashierBusy) return;
    if (desk.draftLines.length || desk.serviceId) {
      setPendingAction({title:"تغییر بیمار",message:"اطلاعات موقت بیمار فعلی پاک می‌شود؛ نوبت‌های ثبت‌شده باقی می‌مانند.",confirmLabel:"تغییر بیمار",run:clearPatientNow});
      return;
    }
    clearPatientNow();
  }

  function clearPatientNow() {
    setEditingLineKey(null);
    setReviewRequested(false);
    desk.startNext();
    desk.setDepartmentId("");
    setInsuranceCode("NONE");
    setPreferredPractitionerId("");
    setShowRegistration(false);
    setRegistrationKey(null);
    setStage(1);
  }

  function onCashierCleared() {
    setStage(2);setAutoPost(false);setCartSlots([]);setDiscounts({});
    const patientId = desk.selectedPatient?.patient_profile_id;
    desk.afterCheckoutCleared();
    if(patientId)setDiscounts(previous=>{const next={...previous};delete next[patientId];return next;});
  }

  // Stage-3 / cashier checkout needs queued lines; a live draft alone is not chargeable.
  const hasQueuedCheckoutLines = desk.draftLines.length > 0;


  function startNext() {
    setEditingLineKey(null);
    desk.startNext();
    desk.setDepartmentId("");
    setInsuranceCode("NONE");
    setPreferredPractitionerId("");
    setShowRegistration(false);
    setRegistrationKey(null);
    setBookingTimeEdited(false);
    setBookingFormRevision(v=>v+1);
    setStage(1);
    window.requestAnimationFrame(() => searchInput.current?.focus());
  }

  function requestReview() {
    if(desk.submitting || desk.pendingConflicts || !desk.draftLines.length || desk.liveDraftLine || editingLineKey)return;
    setStage(3);
  }

  function requestPayment(post=false) {
    if(desk.submitting || desk.pendingConflicts || !desk.draftLines.length || desk.liveDraftLine || editingLineKey)return;
    if(desk.draftLines.some(line=>!line.appointmentId&&!line.product)){setAutoPost(post);setReviewRequested(true);void desk.submitGroup();}else setStage(2);
  }

  function resetDesk() {
    if (desk.submitting || desk.registering || cashierBusy) return;
    setResetConfirm(false);
    startNext();
    setReviewRequested(false);
    setCartSlots([]);
    setDiscounts({});

    router.replace("/desk");
  }

  function requestReset() {
    const hasRegistrationData = showRegistration && !!(desk.firstName || desk.lastName || desk.birthDate || desk.gender || desk.initialCoverage || (desk.nationalId && !(desk.searchMode === "national" && desk.nationalId === desk.query)) || (desk.phone && !(desk.searchMode === "phone" && desk.phone === desk.query)) || desk.identityExceptionReason);
    if (hasRegistrationData || desk.selectedPatient || cartSlots.length || desk.draftLines.length) setResetConfirm(true);
    else resetDesk();
  }

  function openRegistration() {
    const key = JSON.stringify([desk.searchMode, desk.query, desk.departmentId]);
    if (registrationKey !== key) {
      desk.setFirstName("");
      desk.setLastName("");
      desk.setBirthDate("");
      desk.setGender("");
      desk.setInitialCoverage("");
      desk.setIdentityType("IR_NATIONAL_ID");
      desk.setIdentityExceptionReason("");
      desk.setNationalId(desk.patientSearched && desk.searchMode === "national" ? desk.query.trim() : "");
      desk.setPhone(desk.patientSearched && desk.searchMode === "phone" ? desk.query.trim() : "");
      setRegistrationKey(key);
    }
    setShowRegistration(true);
  }

  function snapshotCurrent(slots:CartPatientSlot[]) {
    if(!desk.selectedPatient || !desk.draftLines.length)return slots;
    const id=desk.selectedPatient.patient_profile_id;
    return upsertPatientSlot(slots,desk.selectedPatient,insuranceCode).map(slot=>slot.patient.patient_profile_id===id?{...slot,lines:desk.draftLines.map(line=>({...line}))}:slot);
  }

  function selectCartPatient(slot: CartPatientSlot) {
    if(desk.submitting || desk.pendingConflicts || cashierBusy)return;
    if (slot.patient.patient_profile_id===patientId) return;
    if(desk.serviceId && (desk.liveDraftLine || editingLineKey || !desk.draftLines.some(line=>line.appointmentId))){
      setPendingAction({title:"خدمت ذخیره نشده",message:"تغییرات ذخیره‌نشده فرم فعلی کنار گذاشته می‌شود. ردیف‌های سبد حفظ می‌شوند.",confirmLabel:"تغییر بیمار",run:()=>switchCartPatient(slot)});
      return;
    }
    switchCartPatient(slot);
  }

  function switchCartPatient(slot: CartPatientSlot) {
    setEditingLineKey(null);
    setCartSlots(previous=>removePatientSlot(snapshotCurrent(previous),slot.patient.patient_profile_id));
    setPreserveInsuranceFor(slot.patient.patient_profile_id);
    desk.selectPatient(slot.patient, false);
    desk.clearBookingForm();
    desk.restoreDraftLines(slot.patient.patient_profile_id,slot.lines);
    setPreferredPractitionerId("");
    setInsuranceCode(slot.insuranceCode);
    setStage(stage>=3 ? 3 : 2);
  }

  function goBack() {
    if (stage === 3) setStage(2);
    else if (stage === 2) setStage(1);
  }

  function addCurrentPatientToMultiCart() {
    if(!desk.selectedPatient || desk.submitting || desk.pendingConflicts || cashierBusy)return;
    if(desk.serviceId && (desk.liveDraftLine || editingLineKey || !desk.draftLines.some(line=>line.appointmentId))){
      setPendingAction({title:"خدمت ذخیره نشده",message:"تغییرات ذخیره‌نشده فرم فعلی کنار گذاشته می‌شود؛ سبد بیمار حفظ خواهد شد.",confirmLabel:"افزودن بیمار دیگر",run:addPatientNow});
      return;
    }
    addPatientNow();
  }

  function addPatientNow() {
    setEditingLineKey(null);
    setCartSlots(previous=>snapshotCurrent(previous));

    desk.startNext();
    desk.setDepartmentId("");
    setPreferredPractitionerId("");
    setShowRegistration(false);
    setRegistrationKey(null);
    setReviewRequested(false);
    setStage(1);
  }

  function editCartLine(line: DraftServiceLine) {
    if (line.appointmentId || desk.submitting || desk.pendingConflicts || cashierBusy) return;
    const load = () => {
      if (!desk.loadDraftLine(line)) return;
      setMode("service");
      setEditingLineKey(line.key);
      setStockOverride(line.stockPlan ? {key:JSON.stringify([patientId,line.serviceId,bookingFormRevision+1]),draft:{version:line.stockPlan.expected_bom_version,quantities:Object.fromEntries(line.stockPlan.items.map(i=>[i.item_id,i.quantity_scaled]))}} : null);
      setPreferredPractitionerId(desk.resources.find(r=>r.resource_type==="PRACTITIONER" && line.resourceIds.includes(r.id))?.id ?? "");
      setStage(2);
      setBookingFormRevision(v=>v+1);
      window.requestAnimationFrame(()=>document.querySelector('[data-testid="desk-stage-booking"]')?.scrollIntoView({block:"nearest",behavior:"auto"}));
    };
    if (desk.serviceId && (desk.liveDraftLine || editingLineKey)) setPendingAction({title:"ویرایش خدمت",message:"تغییرات ذخیره‌نشده فرم فعلی کنار گذاشته می‌شود.",confirmLabel:"ویرایش خدمت",run:load});
    else load();
  }

  function clearBookingEditor() {
    setEditingLineKey(null);
    setBookingFormRevision(v=>v+1);
    setBookingTimeEdited(false);
    desk.clearBookingForm();
    setPreferredPractitionerId("");
    if(!desk.waitlistEntryId)desk.setDepartmentId("");
  }

  const visibleCartSlots = desk.selectedPatient ? [...cartSlots.filter(slot=>slot.patient.patient_profile_id!==patientId),
    {key:"active-"+patientId,patient:desk.selectedPatient,insuranceCode,lines:desk.draftLines}] : cartSlots;
  const discountKey=visibleCartSlots.length>1?"group":patientId??"";
  const dirty = !!(desk.selectedPatient || desk.query || showRegistration || cartSlots.length || desk.draftLines.length);
  return (
    <main className={booking ? "reception-workspace visit-desk" : "space-y-5 reception-workspace"} data-step={stage} data-testid="desk-page">
      {booking ? (
        <header className="visit-intro">
          <div className="visit-title">
            <button type="button" onClick={goBack} disabled={desk.submitting || cashierBusy} data-testid="desk-back" aria-label="بازگشت به شناسایی بیمار"><Icon name="arrowRight"/></button>
            <h1>پذیرش جدید</h1>
            <Button size="sm" icon="trash" variant="ghost" className="desk-reset" data-tip="پاک کردن پذیرش" aria-label="پاک کردن پذیرش" disabled={desk.submitting||cashierBusy} onClick={requestReset} data-testid="desk-reset"/>
          </div>
          {(stage === 2 || stage===3) && desk.selectedPatient ? <SelectedSummary key={desk.selectedPatient.patient_profile_id} patient={desk.selectedPatient} onPatientSaved={desk.updateSelectedPatient} lookup={desk.selectedLookup} onClear={clearPatientContext} clearTestId="desk-edit-patient" showChange={false} allowProfile={can(P.patientsViewProfile)} /> : null}
          <div className="visit-links">
            {patientId && desk.selectedPatient?.person_id && can(P.patientsViewProfile) && can(P.patientsViewHistory) && <Link target="_blank" rel="noopener" className="ds-btn ds-btn-subtle" href={`/patients/${patientId}?from=desk&tab=appointments`} data-testid="desk-history"><Icon name="calendar" size="sm"/>تاریخچه نوبت‌ها</Link>}
            {can(P.servicesManage) && can(P.coursesManage) && <DeskSettings services={desk.services} onSaved={()=>setPolicyRevision(v=>v+1)}/>}
            {patientId && (can(P.coursesView) || can(P.coursesManage)) && <VisitFollowups key={patientId} services={desk.services} patientId={patientId}/>}
          </div>
        </header>
      ) : <div className="desk-title-row"><PageHeader title="میز پذیرش" />

      {stage===1?<StageRail
        stage={stage}
        patientDone={!!desk.selectedPatient}
        linesCount={desk.draftLines.length}
        onJump={(s) => {
          if (desk.registering || desk.submitting || cashierBusy) return;
          if (s === 1) {
            setShowRegistration(false);
            setStage(1);
            return;
          }
          if (!desk.selectedPatient) return;
          if (s === 3 && (!hasQueuedCheckoutLines || desk.liveDraftLine || desk.pendingConflicts)) return;
          if(s===3){requestReview();return;}
          setStage(s);
        }}
      />:<span className="desk-stage-caption">پذیرش جدید</span>}
      {dirty ? <Button variant="ghost" icon="trash" className="desk-reset" disabled={desk.submitting || desk.registering || cashierBusy} onClick={requestReset} data-testid="desk-reset">{cartSlots.length?"حذف کل سبد":"پاک کردن"}</Button> : <span aria-hidden="true"/>}</div>}

      <ConfirmDialog open={resetConfirm} title={cartSlots.length?"حذف سبد همه بیماران؟":"پاک کردن اطلاعات پذیرش"} tone="danger" confirmLabel="پاک کردن" onCancel={()=>setResetConfirm(false)} onConfirm={resetDesk} testId="desk-reset-confirm">اطلاعات واردشده و ردیف‌های ذخیره‌نشدهٔ همهٔ بیماران از سبد پاک می‌شوند. نوبت‌ها و پرداخت‌های ثبت‌شده حذف نمی‌شوند.</ConfirmDialog>
      <ConfirmDialog open={!!pendingAction} title={pendingAction?.title ?? ""} tone="danger" confirmLabel={pendingAction?.confirmLabel ?? "تأیید"} onCancel={()=>setPendingAction(null)} onConfirm={()=>{const action=pendingAction;setPendingAction(null);action?.run();}} testId="desk-action-confirm">{pendingAction?.message}</ConfirmDialog>
      {stage===2 && desk.message && desk.lastBooking && desk.lastBooking.patientId === patientId ? (
        <BookingConfirmation
          message={desk.message}
          booking={desk.lastBooking}
          showPatientProfile={!!desk.selectedPatient?.person_id && can(P.patientsViewProfile)}
          onDismiss={()=>desk.setMessage(null)}
          onNext={()=>setPendingAction({title:"پایان پذیرش",message:"نوبت ثبت شده است. سبد بدون ثبت مالی بسته شود؟",confirmLabel:"بیمار بعدی",run:startNext})}
          onContinueToCashier={stage===2 ? requestReview : undefined}
        />
      ) : desk.message && !booking ? (
        <Alert tone="ok" testId="desk-status">
          {desk.message}
        </Alert>
      ) : null}
      {desk.error && stage !== 1 && stage !== 3 ? (
        <Alert tone="danger" testId="desk-error" action={<Button variant="ghost" icon="close" aria-label="بستن خطا" onClick={()=>desk.setError(null)}/>}>
          {desk.error}
        </Alert>
      ) : null}

      {!booking && (desk.selectedPatient || cartSlots.length > 0) ? <div className="desk-navigation">
        {stage > 1 ? (
          <Button variant="ghost" icon="arrowRight" size="sm" disabled={desk.submitting || cashierBusy} onClick={goBack} data-testid="desk-back">
            بازگشت
          </Button>
        ) : null}
        {stage === 1 && desk.selectedPatient ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setStage(2)}
            data-testid="desk-forward"
          >
            مرحله بعد
          </Button>
        ) : null}
        {stage === 1 && cartSlots.length > 0 ? (
          <Button variant="ghost" size="sm" onClick={() => selectCartPatient(cartSlots[0])} data-testid="desk-resume-multi-cart">بازگشت به سبد چند بیمار ({cartSlots.length})</Button>
        ) : null}

      </div> : null}


      <div className={`desk-layout ${stage === 2 || stage===3 ? "desk-layout-booking" : ""}`}>
        <div className={`min-w-0 space-y-3 ${stage === 1 ? "mx-auto max-w-[64rem] w-full" : ""}`}>
          <div ref={setPostedTarget} className="posted-target"/>
          {stage === 1 || !desk.selectedPatient ? (
            <section className="ds-card desk-identification-card" aria-label="شناسایی بیمار" data-testid="desk-stage-patient">
              <div className="desk-identification-header flex flex-wrap items-center justify-between gap-3">
                <h2 className="ds-section-title" data-testid="desk-identification-heading">شناسایی بیمار</h2>
                {!desk.selectedPatient && canRegister && !showRegistration ? (
                  <Button variant="primary" icon="plus" onClick={openRegistration}
                    disabled={desk.patientSearching || (desk.searchReady && !desk.patientSearched)}
                    data-testid="desk-open-registration">بیمار جدید</Button>
                ) : null}
              </div>
              {desk.lookupNeedsScope && activeDepartments.length > 0 && !desk.waitlistEntryId && !desk.selectedPatient ? <SelectMenu label="محدوده مجاز جستجو"
                value={desk.departmentId} onChange={desk.setDepartmentId} testId="desk-lookup-department" searchable
                options={[{value:"",label:"انتخاب محدوده"},...activeDepartments.map(department=>({value:department.id,label:department.department_name}))]} /> : null}
              <PatientPicker
                query={desk.query}
                searchMode={desk.searchMode}
                onSearchModeChange={value => { setShowRegistration(value === "other" && canRegister); setRegistrationKey(null); desk.setSearchMode(value); desk.setIdentityType(value === "other" ? "FOREIGN_FIDA_CODE" : "IR_NATIONAL_ID"); desk.setNationalId("");desk.setPhone("");desk.setFirstName("");desk.setLastName("");desk.setGender("");desk.setBirthDate("");desk.setInitialCoverage("");desk.setIdentityExceptionReason(""); }}
                searchReady={desk.searchReady}
                onQueryChange={value => { if (value !== desk.query) { setShowRegistration(false); setRegistrationKey(null); } desk.setQuery(value); }}
                onSearch={desk.searchPatients}
                patients={desk.patients}
                searching={desk.patientSearching}
                searched={desk.patientSearched}
                selectedPatient={desk.selectedPatient}
                selectedLookup={desk.selectedLookup}
                allowProfile={can(P.patientsViewProfile)}
                disabled={desk.registering}
                onSelect={(patient) => {
                  const prevId = desk.selectedPatient?.patient_profile_id;
                  desk.selectPatient(patient);
                  if (prevId && prevId !== patient.patient_profile_id) {
                    setInsuranceCode("NONE");
                    setPreferredPractitionerId("");
                  }
                  setStage(2);

                }}
                onClear={clearPatientContext}
                inputRef={searchInput}
              />
              {showRegistration && canRegister && !desk.selectedPatient ? <div className="desk-registration-reveal" data-testid="desk-registration-reveal"><div className="desk-registration-reveal-inner">
              {insurers.error ? <Alert>{insurers.error.message}</Alert> : null}
              <PatientQuickRegister
                key={desk.searchMode + ":" + (registrationKey ?? "manual")}
                searchMode={desk.searchMode}
                identityPrefilled={desk.searchMode === "national" && desk.patientSearched && desk.searchReady}
                phonePrefilled={desk.searchMode === "phone" && desk.patientSearched && desk.searchReady}
                firstName={desk.firstName}
                lastName={desk.lastName}
                birthDate={desk.birthDate}
                gender={desk.gender}
                onGenderChange={desk.setGender}
                initialCoverage={desk.initialCoverage}
                onInitialCoverageChange={desk.setInitialCoverage}
                insurers={insurers.data?.items ?? []}
                insuranceUnavailable={!!insurers.error || insurers.loading || !insurers.data}
                onRetryInsurance={insurers.reload}
                nationalId={desk.nationalId}
                phone={desk.phone}
                identityType={desk.identityType}
                identityExceptionReason={desk.identityExceptionReason}
                onFirstNameChange={desk.setFirstName}
                onLastNameChange={desk.setLastName}
                onBirthDateChange={desk.setBirthDate}
                onNationalIdChange={desk.setNationalId}
                onPhoneChange={desk.setPhone}
                onIdentityTypeChange={desk.setIdentityType}
                onIdentityExceptionReasonChange={desk.setIdentityExceptionReason}
                registering={desk.registering}
                onRegister={desk.registerPatient}
              />
              </div></div> : null}
            </section>
          ) : null}


          {(stage === 2 || stage===3) && desk.selectedPatient ? (
            <section className="visit-card visit-editor" aria-label="کاتالوگ و نوبت" data-testid="desk-stage-booking">
              {desk.waitlistEntryId ? <div className="space-y-2" data-testid="desk-waitlist-conversion">
                <p className="text-sm font-medium">تبدیل درخواست لیست انتظار به نوبت</p>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox"
                  checked={desk.acknowledgePreferredWindow} onChange={event => desk.setAcknowledgePreferredWindow(event.target.checked)}
                  disabled={desk.submitting} /> زمان خارج از بازه پیشنهادی بیمار را تأیید می‌کنم</label>
              </div> : null}

              <BookingForm
                policyRevision={policyRevision}
                tabs={can(P.inventoryAdjust)&&can(P.financeInvoiceDraft)&&!desk.waitlistEntryId?<SegmentedControl label="نوع ردیف" value={mode} options={[{value:"service",label:"خدمات",testId:"service-tab"},{value:"product",label:"اقلام",testId:"product-tab"}]} onChange={setMode} disabled={desk.submitting||!!editingLineKey}/>:<h2 className="ds-section-title">خدمات</h2>}
                clearAction={(desk.serviceId || preferredPractitionerId || desk.departmentId || bookingTimeEdited) ? <Button variant="ghost" icon="trash" className="desk-reset" disabled={desk.submitting || !!desk.pendingConflicts} onClick={clearBookingEditor} data-testid="desk-clear-booking" title="پاک کردن فرم خدمت" aria-label="پاک کردن فرم خدمت"/> : null}
                products={mode==="product" ? <Products lines={desk.draftLines} onChange={desk.replaceLines} disabled={desk.submitting}/> : null}
                futureLimit={19-desk.draftLines.reduce((n,l)=>n+(l.key===editingLineKey||l.product||l.appointmentId?0:1+(l.upcoming?.length??0)),0)}
                initial={desk.draftLines.find(l=>l.key===editingLineKey)}
                key={bookingFormRevision}
                selectedPatient={desk.selectedPatient}
                services={desk.services}
                serviceId={desk.serviceId}
                onServiceChange={value=>{setStockOverride(null);desk.changeService(value);}}
                requirementsState={desk.requirementsState}
                requirementsReady={desk.requirementsReady}
                eligibleResources={desk.eligibleResources}
                allResources={desk.resources}
                selectedResourceIds={desk.selectedResourceIds}
                onToggleResource={desk.toggleResource}
                selectionCheck={desk.selectionCheck}
                neededCount={desk.neededCount}
                localStart={desk.localStart}
                onLocalStartChange={value=>{setBookingTimeEdited(true);desk.setLocalStart(value);}}
                durationMinutes={desk.durationMinutes}
                pendingConflicts={desk.pendingConflicts}
                canSubmit={desk.canSubmit}
                submitting={desk.submitting}
                onSubmit={desk.submitAppointment}
                onAddToInvoice={extra => {
                  const previous=desk.draftLines.find(l=>l.key===editingLineKey);
                  const companions=stockPlan?.items.flatMap(item=>{
                    const product=prices.data?.items.find(p=>p.id===item.item_id);
                    if(!product)return [];
                    const quantity=item.quantity_scaled;
                    const old=previous?.companions?.find(c=>c.product?.id===product.id);
                    const priceIrr=quantity*product.default_price_irr;
                    return [{key:old?.key??crypto.randomUUID(),serviceId:"",serviceName:product.item_name,product,quantity,
                      resourceIds:[],resourceNames:[],localStart:desk.localStart,durationMinutes:0,priceIrr,
                      discountIrr:Math.min(old?.discountIrr??0,priceIrr)}];
                  });
                  if(stockReady && desk.addDraftLine(editingLineKey ?? undefined,stockPlan ?? undefined,{...extra,companions})){
                    toast.notify("ok",editingLineKey?"تغییرات خدمت ذخیره شد":"خدمت به پیش‌فاکتور اضافه شد",{pageOrigin:true,dedupeKey:"desk-line"});
                    desk.setMessage(null);
                    setBookingTimeEdited(false);
                    setEditingLineKey(null);
                    setPreferredPractitionerId("");
                    setBookingFormRevision(v=>v+1);
                  }
                }}
                editing={!!editingLineKey}
                onCancelEdit={clearBookingEditor}
                waitlistConversion={!!desk.waitlistEntryId}
                canAddToInvoice={desk.canAddDraftLine && stockReady}
                stockInvalid={stockActive && !stockReady && !stock.loading && !stock.refreshing}
                stockCatalog={stock.data??undefined}
                consumables={stockActive ? prices.error?<Alert action={<Button onClick={prices.reload}>تلاش مجدد</Button>}>{prices.error.message}</Alert>:stock.error ? <Alert action={<Button variant="ghost" size="sm" onClick={stock.reload}>تلاش مجدد</Button>}>{stock.error.message}</Alert> : stock.data?.enabled && (stock.data.items.length>0 || stockDraft) ? <ConsumableEditor key={stockKey} catalog={stock.data} draft={stockDraft} onChange={draft=>setStockOverride({key:stockKey,draft})} disabled={desk.submitting || stock.refreshing}/> : stock.loading ? <p className="ds-hint">در حال دریافت اقلام مصرفی...</p> : null : null}
                queuedCount={desk.draftLines.filter((line) => !line.key.startsWith("booked-")).length}
                onSubmitGroup={desk.submitGroup}
                canSubmitGroup={desk.canSubmitGroup}
                hasAdvancedDepartments={(serviceDepartments.length > 0 || !!desk.departmentId) && !desk.waitlistEntryId}
                departmentBlocked={departmentBlocked}
                departmentId={desk.departmentId}
                advancedOptions={<>{!desk.waitlistEntryId && (serviceDepartments.length > 0 || !!desk.departmentId) ? <div className="desk-department-choice">
                <SelectMenu label="بخش ارائه خدمت (اختیاری)" testId="desk-department" value={desk.departmentId} onChange={desk.setDepartmentId}
                disabled={desk.submitting || !!desk.pendingConflicts}
                options={[{value:"",label:"بدون بخش"},...serviceDepartments.map(dept=>({value:dept.id,label:dept.department_name}))]} />
                <p className="ds-hint">بخش، واحد سازمانی خدمت است؛ اتاق و دستگاه، منابع مورد استفاده هستند.</p>
              </div> : null}
              {bookingDepartments.error ? <Alert action={<Button variant="ghost" size="sm" onClick={bookingDepartments.reload}>تلاش مجدد</Button>}>{bookingDepartments.error.message}</Alert> : null}
</>}
                preferredPractitionerId={preferredPractitionerId}
                onPreferredPractitionerChange={setPreferredPractitionerId}
              />
            </section>
          ) : null}

          {(stage===2||stage===3)&&<DeskLines onClear={desk.submitting || desk.pendingConflicts || cashierBusy ? undefined : ()=>setPendingAction({title:"پاک کردن سبد",message:"تمام ردیف‌های سبد فعلی پاک می‌شوند؛ نوبت‌های ثبت‌شده باقی می‌مانند.",confirmLabel:"پاک کردن سبد",run:()=>{desk.clearDraftLines();if(editingLineKey)clearBookingEditor();}})}
            key={"lines-"+patientId} lines={desk.draftLines} canDiscount={can(P.financeDiscount)}
            disabled={desk.submitting || !!desk.pendingConflicts || cashierBusy} onEdit={editCartLine}
            onChange={lines=>{desk.replaceLines(lines);if(editingLineKey&&!lines.some(l=>l.key===editingLineKey))clearBookingEditor();}}
            practitioners={new Map(desk.resources.filter(r=>r.resource_type==="PRACTITIONER").map(r=>[r.id,r.resource_name]))}
            departments={new Map(activeDepartments.map(d=>[d.id,d.department_name]))}/>}
          {stage >= 2 && stage <= 3 && visibleCartSlots.length>1 ? (
            <MultiPatientCartPanel slots={visibleCartSlots} activePatientId={patientId}
              disabled={desk.submitting || !!desk.pendingConflicts || cashierBusy}
              onSelectPatient={id=>{const slot=cartSlots.find(s=>s.patient.patient_profile_id===id);if(slot)selectCartPatient(slot);}}
              onRemovePatient={stage===2 ? id=>{if(id===patientId)startNext();setCartSlots(prev=>removePatientSlot(prev,id));setDiscounts(prev=>{const next={...prev};delete next[id];return next;});} : undefined}/>
          ) : null}


        </div>

        <aside
          className={`min-w-0 space-y-4 ${stage === 1 ? "hidden" : stage <= 3 ? "desk-cart-sticky" : "mx-auto w-full max-w-3xl"}`}
          aria-label="سبد و صندوق زنده"
          data-testid="desk-cart-column"
        >
          <div data-testid="desk-stage-review">
            <CashierPanel
              feedback={booking && desk.message && !desk.message.includes("پیش‌فاکتور") && !desk.lastBooking ? <span className="visit-success" role="status" data-testid="desk-status">
                {desk.message}<Button variant="ghost" icon="close" aria-label="بستن پیام" onClick={()=>desk.setMessage(null)}/>
              </span> : null}
              footer={footer}
              onNext={resetDesk}
              onNewInvoice={slot=>{
                clearBookingEditor();
                switchCartPatient(slot);
                setCartSlots([]);
                setDiscounts({});
                setStage(2);
              }}
              onAddPatient={FEATURE_FLAGS.multiPatientCart && !desk.waitlistEntryId ? addCurrentPatientToMultiCart : undefined}
              locked={desk.submitting || !!desk.pendingConflicts || cashierBusy}
              bookingError={desk.error}
              postedTarget={postedTarget} slots={visibleCartSlots}
              summaryOnly={stage <= 2}
              onClose={()=>{setAutoPost(false);setStage(2)}}
              reviewOnly={stage===3}
              discount={discounts[discountKey] ?? EMPTY_DISCOUNT}
              onDiscountChange={value=>{if(patientId)setDiscounts(prev=>({...prev,[discountKey]:value}));}}
              onConfirmReview={requestPayment}
              autoPost={autoPost&&!reviewRequested} onPostStarted={()=>setAutoPost(false)}
              onBusyChange={setCashierBusy}
              resourceNames={new Map(desk.resources.filter(r=>r.resource_type==="PRACTITIONER").map(r=>[r.id,r.resource_name]))}
              onReview={requestReview}
              reviewDisabled={!desk.draftLines.length || !!desk.liveDraftLine || !!editingLineKey || desk.submitting || !!desk.pendingConflicts || desk.draftLines.length>40 || desk.draftLines.reduce((n,l)=>n+(l.product||l.appointmentId?0:1+(l.upcoming?.length??0)),0)>20}
              departmentNames={new Map(activeDepartments.map(department => [department.id, department.department_name]))}
              patient={desk.selectedPatient}
              lines={desk.draftLines}
              draft={stage >= 3 ? desk.liveDraftLine : null}

              onEdit={stage===2 && !desk.submitting && !desk.pendingConflicts && !cashierBusy ? editCartLine : undefined}
              onRemove={desk.submitting || desk.pendingConflicts || cashierBusy ? undefined : key=>{desk.removeDraftLine(key);if(editingLineKey===key)clearBookingEditor();}}
              lastBooking={desk.lastBooking?.patientId === patientId ? desk.lastBooking : null}
              onCleared={onCashierCleared}
            />
          </div>
        </aside>
      </div>

      {booking&&<ReturnTop/>}
      {booking && <div ref={setFooter} className="visit-footer" data-testid="desk-footer" />}
      {desk.pendingConflicts ? (
        <OverlapDialog
          conflicts={desk.pendingConflicts}
          submitting={desk.submitting}
          onConfirm={desk.confirmOverlap}
          onDismiss={()=>{setAutoPost(false);setReviewRequested(false);desk.dismissOverlap();}}
          lineLabel={desk.draftLines.find((line) => line.key === desk.pendingConflictLineId)?.serviceName}
        />
      ) : null}
    </main>
  );
}
