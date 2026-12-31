"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useDeskBookingState } from "./useDeskBookingState";
import { useDeskCatalog } from "./useDeskCatalog";
import { useDeskDraftLines } from "./useDeskDraftLines";
import { useDeskFeedback } from "./useDeskFeedback";
import { useDeskPatients } from "./useDeskPatients";
import { useDeskSubmit } from "./useDeskSubmit";
import { tehranNowLocalInput } from "@/lib/tehran";
import type { DraftServiceLine, Patient } from "./types";
import { unsubmittedDeskDraft } from "./checkout-line-binding";

/** Composes the focused desk hooks into the single model consumed by DeskView. */
export function useReceptionDesk() {
  const feedback = useDeskFeedback();
  const booking = useDeskBookingState();
  const catalog = useDeskCatalog(booking.resetForServiceChange);
  const [departmentId, setDepartmentId] = useState("");
  const patients = useDeskPatients(feedback, booking.invalidate, departmentId);
  const drafts = useDeskDraftLines(patients.selectedPatient?.patient_profile_id ?? null);
  const submit = useDeskSubmit({
    feedback,
    state: booking,
    catalog,
    selectedPatient: patients.selectedPatient,
    departmentId,
    draftLines: drafts.draftLines,
    clearDraftLines: drafts.clearDraftLines,
    replaceDraftLines: drafts.replaceDraftLines,
    ensureDraftLine: drafts.ensureDraftLine,
  });

  // Deep-link (?patient=) and register bypass selectPatient — still clear drafts on id change.
  const prevPatientIdRef = useRef<string | null>(null);
  useEffect(() => {
    const nextId = patients.selectedPatient?.patient_profile_id ?? null;
    const prevId = prevPatientIdRef.current;
    if (prevId && nextId && prevId !== nextId) {
      // The queue itself resets synchronously in useDeskDraftLines.
      feedback.setMessage(null);
      feedback.setError(null);
    }
    prevPatientIdRef.current = nextId;
    // Intentionally only patient id — draft/feedback identities change every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patients.selectedPatient?.patient_profile_id]);

  /** Switching patients must drop draft/queued lines so the next patient is never charged. */
  function selectPatient(patient: Patient, fromSearch = true) {
    const prevId = patients.selectedPatient?.patient_profile_id;
    patients.selectPatient(patient, fromSearch);
    if (prevId && prevId !== patient.patient_profile_id) {
      drafts.clearDraftLines();
      feedback.setMessage(null);
      feedback.setError(null);
    }
  }

  function clearPatient() {
    patients.clearSelection();
    drafts.clearDraftLines();
    booking.invalidate();
    feedback.setMessage(null);
    feedback.setError(null);
  }

  /** After successful checkout: drop lines AND lastBooking so the next charge cannot re-bind. */
  function afterCheckoutCleared() {
    drafts.clearDraftLines();
    booking.setLocalStart(tehranNowLocalInput());
    booking.invalidate();
    feedback.setMessage(null);
    feedback.setError(null);
  }

  /** Next-patient shortcut: keeps service and resources, clears patient, time and banners. */
  function startNext() {
    clearPatient();
    catalog.changeService("");
    booking.setLocalStart(tehranNowLocalInput());
  }

  const resourceNames = useMemo(
    () =>
      submit.eligibleResources
        .filter((resource) => booking.selectedResourceIds.includes(resource.id))
        .map((resource) => resource.resource_name),
    [submit.eligibleResources, booking.selectedResourceIds],
  );

  const lineArgs = {
    serviceId: catalog.serviceId,
    departmentId: departmentId || undefined,
    services: catalog.services,
    resourceIds: booking.selectedResourceIds,
    resourceNames,
    localStart: booking.localStart,
    durationMinutes: catalog.durationMinutes,
    selectionOk: submit.selectionCheck.ok,
  };

  const pendingDraft = unsubmittedDeskDraft(drafts.liveDraftLine(lineArgs), drafts.draftLines);

  function addDraftLine(replaceKey?: string, stockPlan?: DraftServiceLine["stockPlan"], extras?:import("./types").VisitExtras) {
    if (!pendingDraft || !drafts.addDraftLine({...lineArgs, stockPlan,extras}, replaceKey)) {
      feedback.setError("برای ذخیره خدمت، خدمت، منابع و زمان را کامل کنید.");
      return false;
    }
    feedback.setError(null);
    feedback.setMessage(replaceKey ? "تغییرات خدمت ذخیره شد" : "خدمت به پیش‌فاکتور اضافه شد");
    catalog.changeService("");
    booking.resetForServiceChange();
    if (!submit.waitlistEntryId) setDepartmentId("");
    return true;
  }

  function loadDraftLine(line: DraftServiceLine) {
    if (line.appointmentId || !drafts.draftLines.some(row=>row.key===line.key && !row.appointmentId)) return false;
    catalog.changeService(line.serviceId);
    catalog.setDurationMinutes(line.durationMinutes);
    booking.setLocalStart(line.localStart);
    booking.restoreResources(line.resourceIds);
    setDepartmentId(line.departmentId ?? "");
    feedback.setError(null);
    feedback.setMessage(null);
    return true;
  }

  function clearBookingForm() {
    catalog.changeService("");
    booking.resetForServiceChange();
    booking.setLocalStart(tehranNowLocalInput());
    feedback.setError(null);
    feedback.setMessage(null);
  }

  const ready = catalog.sessionStatus === "ready" && catalog.catalogReady;
  const bootError =
    catalog.sessionStatus === "error" ? "نشست معتبر نیست" : catalog.catalogError;

  return {
    departmentId,
    setDepartmentId,
    waitlistEntryId: submit.waitlistEntryId,
    acknowledgePreferredWindow: submit.acknowledgePreferredWindow,
    setAcknowledgePreferredWindow: submit.setAcknowledgePreferredWindow,
    ready,
    bootError,
    query: patients.query,
    selectedLookup: patients.selectedLookup,
    setQuery: patients.setQuery,
    searchMode: patients.searchMode,
    setSearchMode: patients.setSearchMode,
    searchReady: patients.searchReady,
    lookupNeedsScope: patients.lookupNeedsScope,
    gender: patients.gender,
    setGender: patients.setGender,
    initialCoverage: patients.initialCoverage,
    setInitialCoverage: patients.setInitialCoverage,
    patients: patients.patients,
    selectedPatient: patients.selectedPatient,
    updateSelectedPatient: patients.updateSelectedPatient,
    selectPatient,
    services: catalog.services,
    serviceId: catalog.serviceId,
    changeService: catalog.changeService,
    requirementsState: catalog.requirementsState,
    requirementsReady: catalog.requirementsReady,
    eligibleResources: submit.eligibleResources,
    selectedResourceIds: booking.selectedResourceIds,
    toggleResource: booking.toggleResource,
    selectionCheck: submit.selectionCheck,
    neededCount: submit.neededCount,
    localStart: booking.localStart,
    setLocalStart: booking.setLocalStart,
    firstName: patients.firstName,
    setFirstName: patients.setFirstName,
    lastName: patients.lastName,
    setLastName: patients.setLastName,
    birthDate: patients.birthDate,
    setBirthDate: patients.setBirthDate,
    nationalId: patients.nationalId,
    setNationalId: patients.setNationalId,
    phone: patients.phone,
    setPhone: patients.setPhone,
    identityType: patients.identityType,
    setIdentityType: patients.setIdentityType,
    identityExceptionReason: patients.identityExceptionReason,
    setIdentityExceptionReason: patients.setIdentityExceptionReason,
    message: feedback.message,
    setMessage: feedback.setMessage,
    setError: feedback.setError,
    error: feedback.error,
    submitting: submit.submitting,
    registering: patients.registering,
    pendingConflicts: booking.pendingConflicts,
    pendingConflictLineId: booking.pendingConflictLineId,
    durationMinutes: catalog.durationMinutes,
    setDurationMinutes: (minutes: number) => catalog.setDurationMinutes(minutes),
    resources: catalog.resources,
    canSubmit: submit.canSubmit,
    patientSearching: patients.searching,
    patientSearched: patients.searched,
    clearPatient,
    lastBooking: booking.lastBooking,
    draftLines: drafts.draftLines,
    replaceLines: drafts.replaceDraftLines,
    liveDraftLine: pendingDraft,
    addDraftLine,
    loadDraftLine,
    canAddDraftLine:
      !submit.waitlistEntryId &&
      !!pendingDraft &&
      !!patients.selectedPatient &&
      catalog.requirementsReady &&
      submit.selectionCheck.ok &&
      !!booking.localStart &&
      !submit.submitting,
    removeDraftLine: drafts.removeDraftLine,
    clearDraftLines: drafts.clearDraftLines,
    restoreDraftLines: drafts.restoreForPatient,
    clearBookingForm,
    afterCheckoutCleared,
    setWalkInNow: () => drafts.setWalkInNow(booking.markWalkInNow),
    canSubmitGroup: !submit.waitlistEntryId && drafts.draftLines.some(line => !line.appointmentId) && !!patients.selectedPatient && !submit.submitting,
    submitGroup: submit.submitGroup,
    startNext,
    searchPatients: patients.searchPatients,
    registerPatient: patients.registerPatient,
    submitAppointment: submit.submitAppointment,
    confirmOverlap: submit.confirmOverlap,
    dismissOverlap: submit.dismissOverlap,
  };
}

export type ReceptionDeskModel = ReturnType<typeof useReceptionDesk>;
