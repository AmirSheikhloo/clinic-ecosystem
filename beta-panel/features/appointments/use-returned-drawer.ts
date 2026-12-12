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
  onAppointment: (id: string, notes: boolean, scrollTop: number, focusCorrection?: boolean) => void;
  onFinance: (target: FinanceDrawerTarget) => void;
  baseReady: boolean;
  sourcePath: "/appointments" | "/dashboard";
}) {
  const { can, me } = useSession();
  const saved = useSyncExternalStore(subscribeWorkspaceReturn,
    () => readWorkspaceDrawer(me?.account_id, sourcePath), () => undefined);
  const [finishedEntry, setFinishedEntry] = useState<string>();
  const done = saved?.entry === finishedEntry;
  const allowed = !done && saved && me?.account_id === saved.owner && can(P.appointmentsDetails)
    && (saved.drawer.kind !== "finance" || can(P.financeInvoiceView));
  const invoiceId = allowed && saved.drawer.kind === "finance" ? saved.drawer.invoiceId : undefined;
  const invoice = useApiQuery<{id:string; patient_id:string; lines:{id:string}[]}>(
    invoiceId ? `/api/v1/finance/invoices/${invoiceId}` : null,
    "بررسی دوبارهٔ دسترسی به صورتحساب ناموفق بود",
  );
  const query = useApiQuery<AppointmentDetails>(allowed ? `/api/v1/appointments/${saved.appointmentId}` : null,
    "بارگذاری دوبارهٔ نوبت ناموفق بود");

  useEffect(() => {
    if (!saved || done || !baseReady) return;
    if (!allowed) { finishWorkspaceDrawerReturn(saved.entry); return; }
    if (query.loading || query.refreshing || (!query.data && !query.error)) return;
    if (invoiceId && (invoice.loading || invoice.refreshing || (!invoice.data && !invoice.error))) return;
    const frame = requestAnimationFrame(() => {
      setFinishedEntry(saved.entry);
      finishWorkspaceDrawerReturn(saved.entry);
      const data = query.data;
      if (query.error || !data || data.appointment_id !== saved.appointmentId) return;
      const drawer = saved.drawer;
      if (drawer.kind === "appointment") {
        if (drawer.patientId && drawer.patientId !== data.patient_profile_id) return;
        focusWorkspaceRow(saved.appointmentId, drawer);
        onAppointment(data.appointment_id, drawer.notes, drawer.scrollTop, drawer.focusCorrection);
      } else if (data.patient_profile_id === drawer.patientId &&
        (!invoiceId || (!invoice.error && invoice.data?.id === invoiceId &&
          invoice.data.patient_id === drawer.patientId &&
          (!drawer.lineId || invoice.data.lines.some(line=>line.id===drawer.lineId))))) {
        focusWorkspaceRow(saved.appointmentId, drawer);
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
  }, [allowed, baseReady, done, invoice.data, invoice.error, invoice.loading, invoice.refreshing, invoiceId, onAppointment, onFinance, query.data, query.error, query.loading, query.refreshing, saved]);
}
