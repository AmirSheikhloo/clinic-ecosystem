import { notFound } from "next/navigation";
import { HistoricalInvoiceReview } from "@/features/finance/HistoricalInvoiceReview";
import { parseUuidQueryParam } from "@/lib/deep-links";

export default async function HistoricalInvoicePage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ patient?: string }>;
}) {
  const appointmentId = parseUuidQueryParam((await params).id);
  const patientId = parseUuidQueryParam((await searchParams).patient ?? null);
  if (!appointmentId || !patientId) notFound();
  return <HistoricalInvoiceReview appointmentId={appointmentId} patientId={patientId} />;
}
