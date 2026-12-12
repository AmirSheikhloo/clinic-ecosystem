"use client";

import { useEffect, useRef, useState } from "react";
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
import { BookingForm } from "./BookingForm";
import { OverlapDialog } from "./OverlapDialog";
import { PatientPicker, SelectedSummary } from "./PatientPicker";
import { CashierPanel } from "./CashierPanel";
import { PatientQuickRegister } from "./PatientQuickRegister";
import { MultiPatientCartPanel } from "./MultiPatientCartPanel";
import {
  removeLineFromPatient,
  removePatientSlot,
  upsertPatientSlot,
  type CartPatientSlot,
} from "./multi-patient-cart";
import { useRouter } from "next/navigation";
import { useReceptionDesk } from "./useReceptionDesk";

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
      title: "بازبینی صورتحساب",
      enabled: patientDone && (linesCount > 0 || stage === 3),
      disabledTitle: !patientDone
        ? "ابتدا بیمار را شناسایی یا ثبت کنید"
        : "حداقل یک خدمت در صف صورتحساب لازم است",
    },
  ];
  return (
    <nav className="desk-progress" aria-label="مراحل پذیرش" data-testid="desk-stage-rail">
      {steps.map((step) => {
        const active = stage === step.id;
        const done = step.id === 1 ? patientDone : step.id === 2 ? linesCount > 0 && stage === 3 : false;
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

export function DeskView() {
  const desk = useReceptionDesk();
  const router = useRouter();
  const [cashierBusy, setCashierBusy] = useState(false);
  const [multiBusy, setMultiBusy] = useState(false);
  const { can, status } = useSession();
  const departments = useApiQuery<{items: {id:string;department_name:string;is_active:boolean}[]}>(
    status === "ready" && (can(P.departmentsView) || can(P.departmentsManage)) ? "/api/v1/ops/departments" : null,
    "بارگذاری بخش‌ها ناموفق بود",
  );
  const activeDepartments = departments.data?.items.filter(dept => dept.is_active) ?? [];
  const searchInput = useRef<HTMLInputElement | null>(null);
  const [stage, setStage] = useState<DeskStage>(1);
  const toast = useToast();
  useEffect(()=>{
    if(stage === 1 && desk.error) toast.notify("danger",desk.error,{dedupeKey:"desk-identification-error",pageOrigin:true});
    else toast.resolve("desk-identification-error");
  },[stage,desk.error,toast]);
  const [bookingFormRevision,setBookingFormRevision]=useState(0);
  const [bookingTimeEdited,setBookingTimeEdited]=useState(false);
  const [showRegistration, setShowRegistration] = useState(false);
  const [resetConfirm, setResetConfirm] = useState(false);
  const canRegister = can(P.patientsRegister);
  const insurers = useApiQuery<{items:{id:string;insurer_name:string}[]}>(
    status === "ready" && showRegistration && canRegister ? "/api/v1/ops/insurance/registration-options" : null,
    "بارگذاری بیمه‌ها ناموفق بود",
  );
  const [registrationKey, setRegistrationKey] = useState<string | null>(null);
  const [insuranceCode, setInsuranceCode] = useState("NONE");
  const [preferredPractitionerId, setPreferredPractitionerId] = useState("");
  const [bookingBinds, setBookingBinds] = useState<Record<string, { appointmentId: string; lines?: Array<{ clientLineId: string; serviceId: string; appointmentId: string }> }>>({});
  const [cartSlots, setCartSlots] = useState<CartPatientSlot[]>([]);
  const [showMulti, setShowMulti] = useState(false);
  const [reviewRequested,setReviewRequested] = useState(false);
  const patientId = desk.selectedPatient?.patient_profile_id ?? null;
  const [seenPatientId, setSeenPatientId] = useState(patientId);
  const [preserveInsuranceFor, setPreserveInsuranceFor] = useState<string | null>(null);

  // Patient-scoped state must be synchronized before the new patient's checkout can render.
  if (seenPatientId !== patientId) {
    setShowRegistration(false);
    setRegistrationKey(null);
    if (!patientId) {
      setStage(1);
      setInsuranceCode("NONE");
      setPreferredPractitionerId("");
    } else if (seenPatientId) {
      if (preserveInsuranceFor !== patientId) setInsuranceCode("NONE");
      setPreferredPractitionerId("");
      setStage(2);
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

  const [seenBooking, setSeenBooking] = useState<typeof desk.lastBooking>(null);
  if (seenBooking !== desk.lastBooking) {
    const booking = desk.lastBooking;
    setSeenBooking(booking);
    // A delayed booking response may not be assigned to the newly selected patient.
    if (booking && booking.patientId === patientId) {
      setBookingBinds((prev) => ({
        ...prev,
        [booking.patientId]: {
          appointmentId: booking.appointmentId,
          lines: booking.lines,
        },
      }));
    }
  }

  // Review is a state transition driven by the current booking result, not an
  // external-system effect. Do not advance while an overlap awaits confirmation.
  if (reviewRequested && !desk.submitting && !desk.pendingConflicts) {
    if (desk.draftLines.length && desk.draftLines.every(line => !!line.appointmentId)) {
      setReviewRequested(false);
      setStage(3);
    } else if (desk.error) {
      setReviewRequested(false);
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

  function clearPatientBinds(patientId: string | undefined) {
    if (!patientId) return;
    setBookingBinds((prev) => {
      if (!(patientId in prev)) return prev;
      const next = { ...prev };
      delete next[patientId];
      return next;
    });
  }

  function clearPatientContext() {
    const patientId = desk.selectedPatient?.patient_profile_id;
    if (desk.submitting || desk.registering || cashierBusy || multiBusy) return;
    if (desk.draftLines.length && !window.confirm("با تغییر بیمار، سبد فعلی پاک می‌شود. نوبت‌های ثبت‌شده باقی می‌مانند. ادامه می‌دهید؟")) return;
    setReviewRequested(false);
    desk.startNext();
    desk.setDepartmentId("");
    clearPatientBinds(patientId);
    setInsuranceCode("NONE");
    setPreferredPractitionerId("");
    setShowRegistration(false);
    setRegistrationKey(null);
    setStage(1);
  }

  function onCashierCleared() {
    const patientId = desk.selectedPatient?.patient_profile_id;
    desk.afterCheckoutCleared();
    // Drop multi-cart appointment binds for this patient so a new booking cannot reuse them.
    clearPatientBinds(patientId);
  }

  // Stage-3 / cashier checkout needs queued lines; a live draft alone is not chargeable.
  const hasQueuedCheckoutLines = desk.draftLines.length > 0;


  function startNext() {
    const patientId = desk.selectedPatient?.patient_profile_id;
    desk.startNext();
    desk.setDepartmentId("");
    clearPatientBinds(patientId);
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
    if(desk.submitting || desk.pendingConflicts || !desk.draftLines.length || desk.liveDraftLine)return;
    if(desk.draftLines.some(line=>!line.appointmentId)){setReviewRequested(true);void desk.submitGroup();}else setStage(3);
  }

  function resetDesk() {
    if (desk.submitting || desk.registering || cashierBusy || multiBusy) return;
    setResetConfirm(false);
    startNext();
    setReviewRequested(false);
    setCartSlots([]);
    setShowMulti(false);
    setBookingBinds({});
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
    if(desk.submitting || desk.pendingConflicts || cashierBusy || multiBusy)return;
    if(desk.serviceId && desk.liveDraftLine && !window.confirm("خدمت اضافه‌نشده کنار گذاشته شود؟"))return;
    setCartSlots(previous=>removePatientSlot(snapshotCurrent(previous),slot.patient.patient_profile_id));
    setPreserveInsuranceFor(slot.patient.patient_profile_id);
    desk.selectPatient(slot.patient);
    desk.clearBookingForm();
    desk.restoreDraftLines(slot.patient.patient_profile_id,slot.lines);
    setPreferredPractitionerId("");
    setInsuranceCode(slot.insuranceCode);
    setStage(2);
  }

  function goBack() {
    if (stage === 3) setStage(2);
    else if (stage === 2) setStage(1);
  }

  function addCurrentPatientToMultiCart() {
    if(!desk.selectedPatient || desk.submitting || desk.pendingConflicts || cashierBusy || multiBusy)return;
    if(desk.liveDraftLine && !window.confirm("خدمت اضافه‌نشده کنار گذاشته شود؟"))return;
    setCartSlots(previous=>snapshotCurrent(previous));
    setShowMulti(true);
    desk.startNext();
    desk.setDepartmentId("");
    setPreferredPractitionerId("");
    setShowRegistration(false);
    setRegistrationKey(null);
    setReviewRequested(false);
    setStage(1);
  }

  const dirty = !!(desk.selectedPatient || desk.query || showRegistration || cartSlots.length || desk.draftLines.length);
  return (
    <main className="space-y-5 reception-workspace" data-testid="desk-page">
      <div className="desk-title-row"><PageHeader title="میز پذیرش" />

      <StageRail
        stage={stage}
        patientDone={!!desk.selectedPatient}
        linesCount={desk.draftLines.length}
        onJump={(s) => {
          if (desk.registering || desk.submitting || cashierBusy || multiBusy) return;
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
      />
      {dirty ? <Button variant="ghost" icon="trash" className="desk-reset" disabled={desk.submitting || desk.registering || cashierBusy || multiBusy} onClick={requestReset} data-testid="desk-reset">پاک کردن</Button> : <span aria-hidden="true"/>}</div>

      <ConfirmDialog open={resetConfirm} title="پاک کردن اطلاعات پذیرش" tone="danger" confirmLabel="پاک کردن" onCancel={()=>setResetConfirm(false)} onConfirm={resetDesk} testId="desk-reset-confirm">اطلاعات واردشده و سبد فعلی پاک می‌شوند. نوبت‌ها و پرداخت‌های ثبت‌شده حذف نمی‌شوند.</ConfirmDialog>
      {desk.message && desk.lastBooking && desk.lastBooking.patientId === patientId ? (
        <BookingConfirmation
          message={desk.message}
          booking={desk.lastBooking}
          showPatientProfile={!!desk.selectedPatient?.person_id && can(P.patientsViewProfile)}
          onNext={startNext}
          onContinueToCashier={requestReview}
        />
      ) : desk.message ? (
        <Alert tone="ok" testId="desk-status">
          {desk.message}
        </Alert>
      ) : null}
      {desk.error && stage !== 1 ? (
        <Alert tone="danger" testId="desk-error">
          {desk.error}
        </Alert>
      ) : null}

      {desk.selectedPatient || cartSlots.length > 0 ? <div className="desk-navigation">
        {stage > 1 ? (
          <Button variant="ghost" icon="arrowRight" size="sm" disabled={desk.submitting || cashierBusy || multiBusy} onClick={goBack} data-testid="desk-back">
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
        {stage === 1 && !showRegistration && cartSlots.length > 0 ? (
          <Button variant="ghost" size="sm" onClick={() => selectCartPatient(cartSlots[0])} data-testid="desk-resume-multi-cart">سبد چندبیمار ({cartSlots.length})</Button>
        ) : null}
        {desk.selectedPatient && stage === 3 ? <Button variant="ghost" size="sm" disabled={cashierBusy || multiBusy} onClick={startNext} data-testid="desk-next-patient">
          بیمار بعدی
        </Button> : null}
      </div> : null}

      {/* 65/35 catalog/cart desktop — single page scroll (no nested scroll regression) */}
      <div className={`desk-layout ${stage === 2 ? "desk-layout-booking" : ""}`}>
        <div className={`min-w-0 space-y-3 ${stage === 1 ? "mx-auto max-w-[64rem] w-full" : stage === 3 && !showMulti && cartSlots.length === 0 ? "hidden" : ""}`}>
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

          {stage === 2 && desk.selectedPatient ? <SelectedSummary key={desk.selectedPatient.patient_profile_id} patient={desk.selectedPatient} lookup={desk.selectedLookup} onClear={clearPatientContext} clearTestId="desk-edit-patient" allowProfile={can(P.patientsViewProfile)} /> : null}
          {stage === 2 && desk.selectedPatient ? (
            <section className="ds-card desk-booking-card" aria-label="کاتالوگ و نوبت" data-testid="desk-stage-booking">
              {desk.waitlistEntryId ? <div className="space-y-2" data-testid="desk-waitlist-conversion">
                <p className="text-sm font-medium">تبدیل درخواست لیست انتظار به نوبت</p>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox"
                  checked={desk.acknowledgePreferredWindow} onChange={event => desk.setAcknowledgePreferredWindow(event.target.checked)}
                  disabled={desk.submitting} /> زمان خارج از بازه پیشنهادی بیمار را تأیید می‌کنم</label>
              </div> : null}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="ds-section-title">افزودن خدمت و نوبت</h2>
                {(desk.serviceId || preferredPractitionerId || desk.departmentId || bookingTimeEdited) ? <Button variant="ghost" icon="trash" className="desk-reset" disabled={desk.submitting || !!desk.pendingConflicts} onClick={()=>{setBookingFormRevision(v=>v+1);setBookingTimeEdited(false);desk.clearBookingForm();setPreferredPractitionerId("");if(!desk.waitlistEntryId)desk.setDepartmentId("");}} data-testid="desk-clear-booking">پاک کردن</Button> : null}
              </div>
              <BookingForm
                key={bookingFormRevision}
                selectedPatient={desk.selectedPatient}
                services={desk.services}
                serviceId={desk.serviceId}
                onServiceChange={desk.changeService}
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
                onAddToInvoice={() => {
                  desk.addDraftLine();
                  setPreferredPractitionerId("");
                }}
                canAddToInvoice={desk.canAddDraftLine}
                queuedCount={desk.draftLines.filter((line) => !line.key.startsWith("booked-")).length}
                onSubmitGroup={desk.submitGroup}
                canSubmitGroup={desk.canSubmitGroup}
                hasAdvancedDepartments={activeDepartments.length > 0 && !desk.waitlistEntryId}
                departmentId={desk.departmentId}
                advancedOptions={<>              {!desk.waitlistEntryId && activeDepartments.length > 0 ? <SelectMenu
                label="بخش نوبت" testId="desk-department" value={desk.departmentId} onChange={desk.setDepartmentId}
                disabled={desk.submitting || !!desk.pendingConflicts}
                options={[{value:"",label:"بدون بخش"},...activeDepartments.map(dept=>({value:dept.id,label:dept.department_name}))]}
              /> : null}
              {departments.error ? <Alert>{departments.error.message}</Alert> : null}
</>}
                onAddPatient={FEATURE_FLAGS.multiPatientCart && !desk.submitting && !desk.pendingConflicts ? addCurrentPatientToMultiCart : undefined}
                preferredPractitionerId={preferredPractitionerId}
                onPreferredPractitionerChange={setPreferredPractitionerId}
              />
            </section>
          ) : null}

          {stage > 1 && (showMulti || cartSlots.length > 0) ? (
            <MultiPatientCartPanel
              bookingsByPatientId={bookingBinds}
              navigationOnly
              onBusyChange={setMultiBusy}
              slots={cartSlots}
              activePatientId={desk.selectedPatient?.patient_profile_id ?? null}
              onSelectPatient={(id) => {
                const slot = cartSlots.find((s) => s.patient.patient_profile_id === id);
                if (slot) selectCartPatient(slot);
              }}
              onRemoveLine={(patientId, lineKey) =>
                setCartSlots((prev) => removeLineFromPatient(prev, patientId, lineKey))
              }
              onRemovePatient={(id) => {
                setCartSlots((prev) => removePatientSlot(prev, id));
                setBookingBinds((prev) => {
                  const next = { ...prev };
                  delete next[id];
                  return next;
                });
              }}
              onClear={() => {
                setCartSlots([]);
                setShowMulti(false);
                setBookingBinds({});
              }}
            />
          ) : null}
        </div>

        <aside
          className={`min-w-0 space-y-4 ${stage === 1 ? "hidden" : stage === 2 ? "desk-cart-sticky" : "mx-auto w-full max-w-3xl"}`}
          aria-label="سبد و صندوق زنده"
          data-testid="desk-cart-column"
        >
          <div data-testid="desk-stage-review">
            <CashierPanel
              summaryOnly={stage !== 3}
              onBusyChange={setCashierBusy}
              resourceNames={new Map(desk.resources.filter(r=>r.resource_type==="PRACTITIONER").map(r=>[r.id,r.resource_name]))}
              onReview={requestReview}
              reviewDisabled={!desk.draftLines.length || !!desk.liveDraftLine || desk.submitting || !!desk.pendingConflicts}
              departmentNames={new Map(activeDepartments.map(department => [department.id, department.department_name]))}
              patient={desk.selectedPatient}
              lines={desk.draftLines}
              draft={stage === 3 ? desk.liveDraftLine : null}
              onClearCart={desk.submitting || desk.pendingConflicts || cashierBusy || multiBusy ? undefined : ()=>{if(window.confirm("سبد فعلی پاک شود؟ نوبت‌های ثبت‌شده باقی می‌مانند."))desk.clearDraftLines();}}
              onRemove={desk.submitting || desk.pendingConflicts || cashierBusy || multiBusy ? undefined : desk.removeDraftLine}
              lastBooking={desk.lastBooking?.patientId === patientId ? desk.lastBooking : null}
              onCleared={onCashierCleared}
            />
          </div>
        </aside>
      </div>

      {desk.pendingConflicts ? (
        <OverlapDialog
          conflicts={desk.pendingConflicts}
          submitting={desk.submitting}
          onConfirm={desk.confirmOverlap}
          onDismiss={()=>{setReviewRequested(false);desk.dismissOverlap();}}
          lineLabel={desk.draftLines.find((line) => line.key === desk.pendingConflictLineId)?.serviceName}
        />
      ) : null}
    </main>
  );
}
