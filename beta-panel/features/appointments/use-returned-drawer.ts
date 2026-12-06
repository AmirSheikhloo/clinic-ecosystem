"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useSession } from "@/components/session/SessionProvider";
import type { FinanceDrawerTarget } from "@/features/finance/AppointmentFinanceDrawer";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { finishWorkspaceDrawerReturn, focusWorkspaceRow, readWorkspaceDrawer, subscribeWorkspaceReturn } from "@/lib/workspace-return";
import type { AppointmentDetails } from "./types";

export function useReturnedDrawer({
  onAppointment, onFinance, baseReady, sourcePath,
}: {
  onAppointment: (id: string, notes: boolean, scrollTop: number) => void;
  onFinance: (target: FinanceDrawerTarget) => void;
  baseReady: boolean;
  sourcePath: "/appointments" | "/dashboard";
}) {
  const { can, me } = useSession();
  const saved = useSyncExternalStore(subscribeWorkspaceReturn,
    () => readWorkspaceDrawer(me?.account_id, sourcePath), () => undefined);
  const [done, setDone] = useState(false);
  const allowed = !done && saved && me?.account_id === saved.owner && can(P.appointmentsDetails)
    && (saved.drawer.kind !== "finance" || can(P.financeInvoiceView));
  const query = useApiQuery<AppointmentDetails>(allowed ? `/api/v1/appointments/${saved.appointmentId}` : null,
    "بارگذاری دوبارهٔ نوبت ناموفق بود");

  useEffect(() => {
    if (!saved || done || !allowed || !baseReady || query.loading || query.refreshing || (!query.data && !query.error)) return;
    const frame = requestAnimationFrame(() => {
      setDone(true);
      finishWorkspaceDrawerReturn();
      const data = query.data;
      if (query.error || !data || data.appointment_id !== saved.appointmentId) return;
      const drawer = saved.drawer;
      if (drawer.kind === "appointment") {
        focusWorkspaceRow(saved.appointmentId, false);
        onAppointment(data.appointment_id, drawer.notes, drawer.scrollTop);
      } else if (data.patient_profile_id === drawer.patientId) {
        focusWorkspaceRow(saved.appointmentId, true);
        onFinance({
          appointmentId: data.appointment_id,
          patientId: data.patient_profile_id,
          patientName: `${data.patient_first_name} ${data.patient_last_name}`,
          serviceName: data.service_name,
          invoiceId: drawer.invoiceId,
          lineId: drawer.lineId,
          restoreScrollTop: drawer.scrollTop,
        });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [allowed, baseReady, done, onAppointment, onFinance, query.data, query.error, query.loading, query.refreshing, saved]);
}
