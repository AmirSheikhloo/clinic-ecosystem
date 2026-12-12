import { notFound } from "next/navigation";
import { AppointmentNotesWorkspace } from "@/features/appointments/AppointmentNotesWorkspace";
import { parseUuidQueryParam } from "@/lib/deep-links";

export default async function AppointmentNotesPage({ params }: { params: Promise<{ id: string }> }) {
  const appointmentId = parseUuidQueryParam((await params).id);
  if (!appointmentId) notFound();
  return <AppointmentNotesWorkspace appointmentId={appointmentId} />;
}
