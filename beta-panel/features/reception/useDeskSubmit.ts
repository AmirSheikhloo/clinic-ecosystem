"use client";

import { consumption } from "./desk-group";
import { FormEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  formatApiError,
  formatTehran,
  sortedConflictIds,
  tehranLocalToUtcIso,
  type BookingIntent,
  type OverlapConflict,
} from "@/lib/client";
import type { GroupBookingIntent } from "@/lib/booking";
import {
  eligibleResourcesForRequirements,
  requiredSelectionCount,
  validateResourceSelection,
} from "@/lib/resources";
import { postGroupAppointments, postManualAppointment } from "./desk-booking-api";
import type { DeskBookingState } from "./useDeskBookingState";
import type { DeskCatalog } from "./useDeskCatalog";
import type { DeskFeedback } from "./useDeskFeedback";
import type { DraftServiceLine, Patient } from "./types";

type Inputs = {
  feedback: DeskFeedback;
  state: DeskBookingState;
  catalog: DeskCatalog;
  selectedPatient: Patient | null;
  departmentId: string;
  draftLines?: DraftServiceLine[];
  clearDraftLines?: () => void;
  replaceDraftLines?: (lines: DraftServiceLine[]) => void;
  ensureDraftLine?: (line: DraftServiceLine) => void;
};

const replayNote = (replayed?: boolean) => (replayed ? " (بازیابی تکرار)" : "");

/** Validation, submit and explicit overlap confirmation for manual bookings. */
export function useDeskSubmit({
  feedback,
  state,
  catalog,
  selectedPatient,
  departmentId,
  draftLines = [],
  clearDraftLines,
  replaceDraftLines,
  ensureDraftLine,
}: Inputs) {
  function remapGroupLinesToCashier(
    lines: Array<{ client_line_id: string; appointment_id: string }>,
  ) {
    const booked=new Map(lines.map(v=>[v.client_line_id,v.appointment_id]));
    const remapped: DraftServiceLine[] = lines.map((line) => {
      const draft = draftLines.find((d) => d.key === line.client_line_id);
      return {
        ...draft,
        upcoming:draft?.upcoming?.map(v=>({...v,appointmentId:booked.get(v.key)})),
        key: `booked-${line.appointment_id}`,
        serviceId: draft?.serviceId ?? "",
        serviceName: draft?.serviceName ?? "",
        departmentId: draft?.departmentId,
        resourceIds: draft?.resourceIds ?? [],
        resourceNames: draft?.resourceNames ?? [],
        localStart: draft?.localStart ?? "",
        durationMinutes: draft?.durationMinutes ?? 0,
        priceIrr: draft?.priceIrr ?? 0,
        stockPlan: draft?.stockPlan,
        appointmentId: line.appointment_id,
      };
    });
    if (replaceDraftLines) replaceDraftLines(draftLines.map(draft => remapped[lines.findIndex(line => line.client_line_id === draft.key)] ?? draft));
    else clearDraftLines?.();
    return remapped.map((line) => ({
      clientLineId: line.key,
      serviceId: line.serviceId,
      appointmentId: line.appointmentId ?? "",
    }));
  }
  const router = useRouter();
  const entryParam = useSearchParams().get("waitlist");
  const waitlistEntryId = entryParam && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(entryParam) ? entryParam : undefined;
  const [acceptedWindowFor, setAcceptedWindowFor] = useState<string>();
  const acknowledgePreferredWindow = !!waitlistEntryId && acceptedWindowFor === waitlistEntryId;
  const setAcknowledgePreferredWindow = (checked: boolean) => setAcceptedWindowFor(checked ? waitlistEntryId : undefined);
  const { setError, setMessage } = feedback;
  const {
    selectedResourceIds,
    localStart,
    pendingConflicts,
    setPendingConflicts,
    pendingConflictLineId,
    setPendingConflictLineId,
    pendingLineConflicts,
    setPendingLineConflicts,
    setLastBooking,
    keyStore,
  } = state;
  const { serviceId, requirements, requirementsReady, resources, durationMinutes, services } = catalog;
  const [submitting, setSubmitting] = useState(false);
  const confirmingRef = useRef(false);
  const patientId = selectedPatient?.patient_profile_id ?? null;
  const committedPatient = useRef<{ id: string | null } | null>(null);
  useLayoutEffect(() => {
    committedPatient.current = { id: patientId };
    return () => { committedPatient.current = null; };
  }, [patientId]);

  const resourcesById = useMemo(() => new Map(resources.map((item) => [item.id, item])), [resources]);
  const eligibleResources = useMemo(
    () => eligibleResourcesForRequirements(resources, requirements),
    [resources, requirements],
  );
  const selectionCheck = useMemo(
    () => validateResourceSelection(requirements, selectedResourceIds, resourcesById),
    [requirements, selectedResourceIds, resourcesById],
  );
  const neededCount = requiredSelectionCount(requirements);

  function recordBooking(
    appointmentId: string,
    startIso: string,
    flags: {
      overlapAcknowledged: boolean;
      replayed?: boolean;
      lines?: Array<{ clientLineId: string; serviceId: string; appointmentId: string }>;
    },
  ) {
    if (!selectedPatient) return;
    setLastBooking({
      appointmentId,
      startIso,
      patientId: selectedPatient.patient_profile_id,
      patientName: `${selectedPatient.first_name} ${selectedPatient.last_name}`,
      serviceName: services.find((item) => item.id === serviceId)?.service_name ?? "",
      overlapAcknowledged: flags.overlapAcknowledged,
      replayed: !!flags.replayed,
      lines: flags.lines,
    });
  }

  /** After a single-service book, keep a cashier line bound to that appointment. */
  function queueSingleBookForCashier(appointmentId: string, startLocal: string) {
    if (!serviceId || !ensureDraftLine) return null;
    const service = services.find((item) => item.id === serviceId);
    if (!service) return null;
    const clientLineId = `booked-${appointmentId}`;
    const line: DraftServiceLine = {
      key: clientLineId,
      serviceId,
      serviceName: service.service_name,
      departmentId: departmentId || undefined,
      resourceIds: [...selectedResourceIds],
      resourceNames: selectedResourceIds.map((id) => resourcesById.get(id)?.resource_name ?? id),
      localStart: startLocal,
      durationMinutes,
      priceIrr: service.default_price_irr ?? 0,
      appointmentId,
    };
    ensureDraftLine(line);
    return { clientLineId, serviceId, appointmentId };
  }

  function baseIntent(overrides: Partial<BookingIntent> = {}): BookingIntent | null {
    if (!selectedPatient || !serviceId || !localStart) return null;
    return {
      patientId: selectedPatient.patient_profile_id,
      serviceId,
      departmentId: waitlistEntryId ? undefined : departmentId || undefined,
      resourceIds: selectedResourceIds,
      startLocal: localStart,
      durationMinutes,
      acknowledgeOverlap: false,
      acknowledgedConflictIds: [],
        waitlistEntryId,
      acknowledgePreferredWindow,
      ...overrides,
    };
  }

  function buildGroupIntent(
    ackByLine: Record<string, OverlapConflict[]> | null = null,
  ): GroupBookingIntent | null {
    const queued = draftLines.filter(line => !line.appointmentId && !line.product).flatMap(line=>[
      line,...(line.upcoming??[]).map(future=>({...line,...future,confirmVisit:false,note:undefined,stockPlan:undefined}))
    ]);
    if (!selectedPatient || queued.length === 0) return null;
    return {
      patientId: selectedPatient.patient_profile_id,
        lines: queued.map((line) => {
        const lineConflicts = ackByLine?.[line.key];
        return {
          clientLineId: line.key,
          course:line.course,note:line.note,confirmVisit:line.confirmVisit,
          stockPlan: consumption(line),
          serviceId: line.serviceId,
          departmentId: line.departmentId,
          resourceIds: line.resourceIds,
          startLocal: line.localStart,
          durationMinutes: line.durationMinutes,
          acknowledgeOverlap: !!lineConflicts,
          acknowledgedConflictIds: lineConflicts ? sortedConflictIds(lineConflicts) : [],
        };
      }),
    };
  }

  function applyGroupConflicts(lineConflicts: Record<string, OverlapConflict[]>) {
    const entries = Object.entries(lineConflicts);
    if (!entries.length) {
      setPendingConflicts([]);
      setPendingConflictLineId(null);
      setPendingLineConflicts({});
      return;
    }
    setPendingLineConflicts(lineConflicts);
    // Confirm resubmits the whole group with per-line acks. Dialog lists every
    // conflicting draft line's conflicts so none are silently hidden.
    const [lineId] = entries[0];
    setPendingConflictLineId(lineId);
    const merged = entries.flatMap(([, conflicts]) => conflicts);
    setPendingConflicts(merged);
    const names = entries.map(
      ([id]) => draftLines.find((line) => line.key === id)?.serviceName ?? id,
    );
    setError(
      names.length === 1
        ? `تداخل برای «${names[0]}» — گروه ثبت نشد (همه یا هیچ)`
        : `تداخل در ${names.length} ردیف (${names.join("، ")}) — گروه ثبت نشد (همه یا هیچ)`,
    );
  }

  const selectionOk: boolean = selectionCheck.ok;
  const canSubmit =
    catalog.catalogReady &&
    !!selectedPatient &&
    requirementsReady &&
    selectionOk &&
    !!localStart &&
    !submitting &&
    !pendingConflicts;

  async function submitAppointment(event: FormEvent) {
    event.preventDefault();
    if (submitting || !canSubmit) return;
    setError(null);
    // Keep prior booking confirmation visible during idempotent replay so the
    // status banner does not blink away before the replay response lands.
    if (!state.lastBooking) setMessage(null);
    const intent = baseIntent();
    if (!intent) {
      setError("بیمار، خدمت و زمان الزامی است");
      return;
    }
    if (!requirementsReady) {
      setError("الزامات منابع هنوز آماده نیست");
      return;
    }
    if (!selectionCheck.ok) {
      setError(selectionCheck.message);
      return;
    }
    setSubmitting(true);
    const requestContext = committedPatient.current;
    try {
      const { response, data, startIso, conflicts } = await postManualAppointment(
        intent,
        keyStore.current.keyFor(intent),
      );
      if (!requestContext || requestContext !== committedPatient.current) return;
      if (response.status === 401) {
        router.replace("/login?expired=1");
        return;
      }
      if (conflicts) {
        setPendingConflicts(conflicts);
        setPendingConflictLineId(null);
        setPendingLineConflicts(null);
        setError(null);
        return;
      }
      if (!response.ok) {
        setError(formatApiError(data, "ثبت نوبت ناموفق بود"));
        return;
      }
      setPendingConflicts(null);
      setPendingConflictLineId(null);
      setPendingLineConflicts(null);
      setMessage(
        `نوبت ثبت شد — کد پیگیری: ${data.appointment_id}${replayNote(data.replayed)} — ${formatTehran(startIso)}`,
      );
      const appointmentId = String(data.appointment_id);
      const queued = queueSingleBookForCashier(appointmentId, intent.startLocal);
      recordBooking(appointmentId, startIso, {
        overlapAcknowledged: false,
        replayed: data.replayed,
        lines: queued ? [queued] : undefined,
      });
    } catch {
      if (!requestContext || requestContext !== committedPatient.current) return;
      setError(
        "ارتباط با سرور برقرار نشد و نتیجه نامشخص است. می‌توانید دوباره «ثبت نوبت» را بزنید؛ نوبت تکراری ایجاد نمی‌شود.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function confirmOverlap() {
    if (!pendingConflicts || submitting || confirmingRef.current) return;
    confirmingRef.current = true;
    setSubmitting(true);
    const requestContext = committedPatient.current;
    setError(null);
    try {
      // Group path: ack belongs to a specific draft line, never the current form selection.
      if (pendingConflictLineId && pendingLineConflicts && draftLines.length > 0) {
        const intent = buildGroupIntent(pendingLineConflicts);
        if (!intent) {
          setError("درخواست تأیید ناقص است");
          return;
        }
        const { response, data, lineConflicts } = await postGroupAppointments(
          intent,
          keyStore.current.keyForGroup(intent),
        );
        if (!requestContext || requestContext !== committedPatient.current) return;
        if (response.status === 401) {
          router.replace("/login?expired=1");
          return;
        }
        if (lineConflicts && Object.keys(lineConflicts).length > 0) {
          applyGroupConflicts(lineConflicts);
          keyStore.current.clear();
          setError("تعارض‌ها تغییر کرده است — فهرست به‌روز شد؛ دوباره تأیید کنید");
          return;
        }
        if (response.status === 403) {
          setPendingConflicts(null);
          setPendingConflictLineId(null);
          setPendingLineConflicts(null);
          setError("اجازه تأیید تداخل نوبت دستی برای این کاربر وجود ندارد");
          return;
        }
        if (!response.ok) {
          setError(formatApiError(data, "تأیید تداخل گروه ناموفق بود"));
          return;
        }
        setPendingConflicts(null);
        setPendingConflictLineId(null);
        setPendingLineConflicts(null);
        const ids = (data.lines ?? []).map((line) => line.appointment_id);
        const bookedLinks = remapGroupLinesToCashier(data.lines ?? []);
        setMessage(
          `گروه پذیرش با تأیید تداخل ثبت شد — ${ids.length} نوبت: ${ids.join("، ")}${replayNote(data.replayed)}`,
        );
        const firstLine = data.lines?.[0];
        if (firstLine) {
          const draftStart =
            draftLines.find((d) => d.key === firstLine.client_line_id)?.localStart || localStart;
          recordBooking(
            firstLine.appointment_id,
            draftStart ? tehranLocalToUtcIso(draftStart) : "",
            {
              overlapAcknowledged: true,
              replayed: data.replayed,
              lines: bookedLinks,
            },
          );
        }
        return;
      }

      const intent = baseIntent({
        acknowledgeOverlap: true,
        acknowledgedConflictIds: sortedConflictIds(pendingConflicts),
      });
      if (!intent) {
        setError("درخواست تأیید ناقص است");
        return;
      }
      const { response, data, startIso, conflicts } = await postManualAppointment(
        intent,
        keyStore.current.keyFor(intent),
      );
      if (!requestContext || requestContext !== committedPatient.current) return;
      if (response.status === 401) {
        router.replace("/login?expired=1");
        return;
      }
      if (conflicts) {
        setPendingConflicts(conflicts);
        keyStore.current.clear();
        setError("تعارض‌ها تغییر کرده است — فهرست به‌روز شد؛ دوباره تأیید کنید");
        return;
      }
      if (response.status === 403) {
        setPendingConflicts(null);
        setError("اجازه تأیید تداخل نوبت دستی برای این کاربر وجود ندارد");
        return;
      }
      if (!response.ok) {
        setError(formatApiError(data, "تأیید تداخل ناموفق بود"));
        return;
      }
      setPendingConflicts(null);
      setMessage(
        `نوبت با تأیید تداخل ثبت شد — کد پیگیری: ${data.appointment_id}${replayNote(data.replayed)} — ${formatTehran(startIso)}`,
      );
      const appointmentId = String(data.appointment_id);
      const queued = queueSingleBookForCashier(appointmentId, intent.startLocal);
      recordBooking(appointmentId, startIso, {
        overlapAcknowledged: true,
        replayed: data.replayed,
        lines: queued ? [queued] : undefined,
      });
    } catch {
      if (!requestContext || requestContext !== committedPatient.current) return;
      setError(
        "ارتباط با سرور برقرار نشد و نتیجه نامشخص است. می‌توانید دوباره تأیید کنید؛ نوبت تکراری ایجاد نمی‌شود.",
      );
    } finally {
      confirmingRef.current = false;
      setSubmitting(false);
    }
  }

  function dismissOverlap() {
    setPendingConflicts(null);
    setPendingConflictLineId(null);
    setPendingLineConflicts(null);
    keyStore.current.clear();
  }

  /**
   * Submit queued service lines as one atomic group under a single Idempotency-Key.
   * On 409, conflicts are shown for the specific client_line_id; drafts are preserved.
   */
  async function submitGroup() {
    if (waitlistEntryId) { setError("برای تبدیل درخواست، یک نوبت از فرم ثبت نوبت ذخیره کنید."); return; }
    if (submitting || !selectedPatient || draftLines.length === 0) return;
    setError(null);
    setMessage(null);
    setSubmitting(true);
    const requestContext = committedPatient.current;
    try {
      const intent = buildGroupIntent(pendingLineConflicts);
      if (!intent) {
        setError("گروه پذیرش ناقص است");
        return;
      }
      const { response, data, lineConflicts } = await postGroupAppointments(
        intent,
        keyStore.current.keyForGroup(intent),
      );
      if (!requestContext || requestContext !== committedPatient.current) return;
      if (response.status === 401) {
        router.replace("/login?expired=1");
        return;
      }
      if (lineConflicts && Object.keys(lineConflicts).length > 0) {
        applyGroupConflicts(lineConflicts);
        return;
      }
      if (!response.ok) {
        setError(formatApiError(data, "ثبت گروه ناموفق بود"));
        return;
      }
      setPendingConflicts(null);
      setPendingConflictLineId(null);
      setPendingLineConflicts(null);
      const ids = (data.lines ?? []).map((line) => line.appointment_id);
      const bookedLinks = remapGroupLinesToCashier(data.lines ?? []);
      setMessage(
        `گروه پذیرش ثبت شد — ${ids.length} نوبت: ${ids.join("، ")}${replayNote(data.replayed)}`,
      );
      const firstLine = data.lines?.[0];
      if (firstLine) {
        const draftStart =
          draftLines.find((d) => d.key === firstLine.client_line_id)?.localStart || localStart;
        recordBooking(
          firstLine.appointment_id,
          draftStart ? tehranLocalToUtcIso(draftStart) : "",
          {
            overlapAcknowledged: false,
            replayed: data.replayed,
            lines: bookedLinks,
          },
        );
      }
    } catch {
      if (!requestContext || requestContext !== committedPatient.current) return;
      // Preserve drafts on network error — atomic group either fully committed or not.
      setError(
        "ارتباط با سرور برقرار نشد و نتیجه نامشخص است. پیش‌فاکتور حفظ شد؛ می‌توانید دوباره ثبت کنید — نوبت تکراری ایجاد نمی‌شود.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return {
    waitlistEntryId,
    acknowledgePreferredWindow,
    setAcknowledgePreferredWindow,
    eligibleResources,
    selectionCheck,
    neededCount,
    canSubmit,
    submitting,
    submitAppointment,
    confirmOverlap,
    dismissOverlap,
    submitGroup,
  };
}
