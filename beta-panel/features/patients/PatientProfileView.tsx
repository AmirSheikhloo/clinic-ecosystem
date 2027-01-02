"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { AccessDenied } from "@/components/feedback/AccessDenied";
import { Alert } from "@/components/feedback/Alert";
import { QueryBoundary } from "@/components/feedback/QueryBoundary";
import { useToast } from "@/components/feedback/Toast";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { PageHeader } from "@/components/ui/PageHeader";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { ActiveBadge } from "@/components/ui/StatusBadge";
import { useSession } from "@/components/session/SessionProvider";
import { apiJson } from "@/lib/api";
import { appointmentsPatientListHref, financePatientHref } from "@/lib/deep-links";
import { formatJalaliDate, formatJalaliFromTehranYmd } from "@/lib/format/jalali";
import { identityTypeFa } from "@/lib/format/operational-status";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { continueWorkspace, startWorkspaceReturn, workspaceReturnHref } from "@/lib/workspace-return";
import { PatientCoursesPanel } from "@/features/courses/PatientCoursesPanel";
import { PatientDossierOps } from "./PatientDossierOps";
import { PatientEditForm } from "./PatientEditForm";
import { PatientHistory } from "./PatientHistory";
import { PatientInsurance } from "./PatientInsurance";
import { PatientReferralSource } from "./PatientReferralSource";
import type { PatientRow } from "./types";

export function PatientProfileView({ patientId }: { patientId: string }) {
  // Remount the whole patient-scoped editor on identity change, including in-flight local UI state.
  return <PatientProfileContent key={patientId} patientId={patientId} />;
}

function PatientProfileContent({ patientId }: { patientId: string }) {
  const { can, status, me } = useSession();
  const historyOnly = useSearchParams().get("tab")==="appointments";
  const fromDesk = useSearchParams().get("from") === "desk";
  const returnHref = workspaceReturnHref(me?.account_id);
  const toast = useToast();
  const [override, setOverride] = useState<PatientRow | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const allowed = can(P.patientsViewProfile);
  const query = useApiQuery<PatientRow>(allowed ? `/api/v1/patients/${patientId}` : null, "بارگذاری پرونده ناموفق بود");

  if (status === "loading") return <PageSkeleton />;
  if (!allowed) return <AccessDenied what="مشاهدهٔ پروندهٔ بیمار" />;

  const overrideForPatient =
    override && override.patient_profile_id === patientId ? override : null;
  const patient =
    overrideForPatient && query.data && overrideForPatient.aggregate_version >= query.data.aggregate_version
      ? overrideForPatient
      : query.data;

  async function toggleActive(target: PatientRow) {
    if (busy) return;
    setBusy(true);
    setStatusError(null);
    const result = await apiJson<PatientRow>(`/api/v1/patients/${target.patient_profile_id}`, {
      method: "PATCH",
      version: target.aggregate_version,
      body: { is_active: !target.is_active },
      fallbackMessage: "تغییر وضعیت ناموفق بود",
    });
    setBusy(false);
    setConfirming(false);
    if (!result.ok) {
      setStatusError(result.status === 412 ? "پرونده توسط کاربر دیگری تغییر کرده است؛ صفحه را تازه کنید." : result.message);
      return;
    }
    setOverride(result.data);
    toast.success(result.data.is_active ? "بیمار فعال شد" : "بیمار غیرفعال شد");
  }

  function reload() {
    setOverride(null);
    setStatusError(null);
    query.reload();
  }

  return (
    <main className="space-y-6 " data-testid="patient-profile-page">
      <QueryBoundary loading={query.loading && !patient} error={query.error} deniedWhat="مشاهدهٔ پروندهٔ بیمار" onRetry={query.reload}>
        {patient && (
          <>
            <PageHeader
              title={`${patient.first_name} ${patient.last_name}`}
              description={
                <span className="inline-flex flex-wrap items-center gap-x-4 gap-y-1">
                  <ActiveBadge active={patient.is_active} />
                  <span className="tabular-nums">شماره پرونده: {patient.dossier_number ?? "—"}</span>
                  <span className="tabular-nums">تاریخ تولد: {patient.birth_date ? formatJalaliFromTehranYmd(patient.birth_date) : "ثبت نشده"}</span>
                  {(patient.display_identifier ?? patient.masked_identifier) ? (
                    <span className="tabular-nums" data-testid="patient-masked-id">
                      شناسه: {(patient.display_identifier ?? patient.masked_identifier)}
                      {patient.identifier_type ? ` (${identityTypeFa(patient.identifier_type)})` : ""}
                    </span>
                  ) : null}
                  {(patient.display_phone ?? patient.masked_phone) ? (
                    <span className="tabular-nums" data-testid="patient-masked-phone">
                      تلفن: {(patient.display_phone ?? patient.masked_phone)}
                    </span>
                  ) : null}
                  <span className="tabular-nums">ثبت: {formatJalaliDate(patient.created_at_utc)}</span>
                </span>
              }
              actions={
                <>
                  {fromDesk ? <Link href="/desk" onClick={e=>{if(history.length===1){e.preventDefault();window.close();}}} scroll={false} className="ds-btn ds-btn-navigation desk-return" data-testid="patient-return-desk">بازگشت به میز پذیرش</Link> : returnHref ? <Link href={returnHref} scroll={false} className="ds-btn ds-btn-navigation"
                    onClick={() => startWorkspaceReturn(me?.account_id)}>بازگشت به نمای قبلی</Link>
                    : <Link href="/patients" className="ds-btn ds-btn-ghost">فهرست بیماران</Link>}
                  {can(P.appointmentsList) && (
                    <Link
                      href={appointmentsPatientListHref(patient.patient_profile_id)}
                      onClick={event=>{
                        if(!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey)
                          continueWorkspace(me?.account_id,patient.patient_profile_id,event.currentTarget.href);
                      }}
                      className="ds-btn ds-btn-ghost"
                      data-testid="patient-calendar"
                    >
                      مدیریت نوبت‌ها
                    </Link>
                  )}
                  {can(P.financeInvoiceView) && (
                    <Link href={financePatientHref(patient.patient_profile_id)} onClick={event=>{
                      if(!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey)
                        continueWorkspace(me?.account_id,patient.patient_profile_id,event.currentTarget.href);
                    }} className="ds-btn ds-btn-ghost" data-testid="patient-finance-workspace">مالی</Link>
                  )}
                  {patient.is_active && can(P.appointmentsSchedule) && (
                    <Link href={`/desk?patient=${patient.patient_profile_id}`} className="ds-btn ds-btn-primary" data-testid="patient-book">
                      نوبت‌دهی در میز پذیرش
                    </Link>
                  )}
                  {can(P.patientsSetActive) && (
                    <Button variant={patient.is_active ? "danger" : "ghost"} onClick={() => setConfirming(true)} data-testid="patient-toggle-active">
                      {patient.is_active ? "غیرفعال‌سازی" : "فعال‌سازی"}
                    </Button>
                  )}
                </>
              }
            />
            <ConfirmDialog
              open={confirming}
              title={patient.is_active ? "غیرفعال‌سازی بیمار" : "فعال‌سازی بیمار"}
              confirmLabel={patient.is_active ? "غیرفعال‌سازی" : "فعال‌سازی"}
              tone={patient.is_active ? "danger" : "primary"}
              busy={busy}
              testId="patient-toggle-dialog"
              onCancel={() => setConfirming(false)}
              onConfirm={() => void toggleActive(patient)}
            >
              <p>
                {patient.is_active
                  ? `«${patient.first_name} ${patient.last_name}» از فهرست پیش‌فرض بیماران و نوبت‌دهی جدید کنار گذاشته می‌شود؛ سابقهٔ پرونده و نوبت‌های قبلی حفظ می‌شود.`
                  : `«${patient.first_name} ${patient.last_name}» دوباره در فهرست بیماران فعال و نوبت‌دهی قرار می‌گیرد.`}
              </p>
            </ConfirmDialog>
            {statusError && <Alert testId="patient-status-error">{statusError}</Alert>}
            {historyOnly && can(P.patientsViewHistory) && <PatientHistory key={patientId} patientId={patientId} />}
            <div className={historyOnly?"":"grid grid-cols-1 gap-6 lg:grid-cols-2"}>
              <div id="patient-edit" className="scroll-mt-24"><PatientEditForm
                key={patient.aggregate_version}
                patient={patient}
                canUpdate={can(P.patientsUpdate)}
                onSaved={(row, message) => {
                  setOverride(row);
                  toast.success(message);
                }}
                onStale={reload}
              /></div>
              {historyOnly ? null : can(P.patientsViewHistory) ? (
                <PatientHistory key={patientId} patientId={patientId} />
              ) : (
                <AccessDenied what="مشاهدهٔ سابقهٔ نوبت‌ها" />
              )}
            </div>
            <PatientInsurance patientId={patientId} />
            <PatientReferralSource patientId={patientId} />
            <div id="patient-courses"><PatientCoursesPanel key={patientId} patientId={patientId} patientActive={patient.is_active} /></div>
            <PatientDossierOps key={patientId} patientId={patientId} />
          </>
        )}
      </QueryBoundary>
    </main>
  );
}
