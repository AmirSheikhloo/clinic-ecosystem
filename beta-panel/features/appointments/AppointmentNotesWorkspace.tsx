"use client";

import Link from "next/link";
import { startWorkspaceReturn, workspaceReturnHref } from "@/lib/workspace-return";
import { useState } from "react";
import { AccessDenied } from "@/components/feedback/AccessDenied";
import { QueryBoundary } from "@/components/feedback/QueryBoundary";
import { useSession } from "@/components/session/SessionProvider";
import { PageHeader } from "@/components/ui/PageHeader";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { formatTehran } from "@/lib/client";
import { tehranYmdOf } from "@/lib/tehran";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { AppointmentNotes } from "./AppointmentNotes";
import type { AppointmentDetails } from "./types";

export function AppointmentNotesWorkspace({ appointmentId }: { appointmentId: string }) {
  const { me } = useSession();
  return <ScopedAppointmentNotes key={`${me?.account_id}:${me?.dashboard_scope_revision}:${appointmentId}`}
    appointmentId={appointmentId} />;
}

function ScopedAppointmentNotes({ appointmentId }: { appointmentId: string }) {
  const { can, status, me } = useSession();
  const returnHref = workspaceReturnHref(me?.account_id);
  const [dirty, setDirty] = useState(false);
  const allowed = can(P.appointmentsDetails);
  const query = useApiQuery<AppointmentDetails>(
    status === "ready" && allowed ? `/api/v1/appointments/${appointmentId}` : null,
    "بارگذاری نوبت ناموفق بود",
  );
  if (status === "loading") return <PageSkeleton />;
  if (!allowed) return <AccessDenied what="مشاهدهٔ یادداشت‌های نوبت" />;
  const appointment = query.data;
  return <main className="space-y-5" data-testid="appointment-notes-workspace">
    <PageHeader title="تاریخچه و گزارش یادداشت‌های نوبت" description={appointment
      ? `${appointment.patient_first_name} ${appointment.patient_last_name} · ${appointment.service_name} · ${formatTehran(appointment.scheduled_start_at_utc)}`
      : undefined}
      actions={appointment && !dirty ? <Link className="ds-btn ds-btn-navigation" scroll={false}
        onClick={() => startWorkspaceReturn(me?.account_id)}
        href={returnHref ?? `/appointments?view=list&date=${tehranYmdOf(appointment.scheduled_start_at_utc)}&open=${appointmentId}`}>
        {returnHref ? "بازگشت به نمای قبلی" : "بازگشت به نوبت"}
      </Link> : undefined} />
    <QueryBoundary loading={query.loading} error={query.error} deniedWhat="مشاهدهٔ یادداشت‌های نوبت" onRetry={query.reload}>
      {appointment ? <div className="ds-card p-4">
        <AppointmentNotes full appointmentId={appointmentId} onChanged={query.reload} onDraftChange={setDirty} />
      </div> : null}
    </QueryBoundary>
  </main>;
}
