import { apiJson } from "@/lib/api";
import type { PrintJobKind, PrintJobRecord, PrintJobStatus } from "./printJobs";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: string | null | undefined): boolean {
  return Boolean(value && UUID_RE.test(value));
}

/** Nil UUID placeholder — accepted for TEST jobs; server stores invoice_id=null. */
export const TEST_PRINT_INVOICE_PLACEHOLDER = "00000000-0000-4000-8000-000000000000";

type PersistArgs = {
  job: PrintJobRecord;
  /** When local batch-/pj- ids are not UUIDs, supply UUID-safe substitutes for the API. */
  batchId?: string | null;
  parentJobId?: string | null;
  autoIntentKey?: string | null;
};

type PersistResult = { ok: true; serverJobId: string } | { ok: false; message: string };

/**
 * Best-effort server record of a simulated print job.
 * Never mutates finance; failures leave the local spool result intact.
 */
export async function persistServerPrintJob(args: PersistArgs): Promise<PersistResult> {
  const { job } = args;
  const kind: PrintJobKind = job.kind;
  const invoiceId =
    kind === "TEST"
      ? TEST_PRINT_INVOICE_PLACEHOLDER
      : isUuid(job.invoiceId)
        ? job.invoiceId
        : null;
  if (!invoiceId) {
    return { ok: false, message: "شناسه صورتحساب برای ثبت کار چاپ در سرور معتبر نیست" };
  }

  const batchId = args.batchId && isUuid(args.batchId) ? args.batchId : null;
  const parentJobId = args.parentJobId && isUuid(args.parentJobId) ? args.parentJobId : null;

  const status: PrintJobStatus =
    job.status === "SPOOLED" ||
    job.status === "FAILED" ||
    job.status === "QUEUED" ||
    job.status === "UNKNOWN" ||
    job.status === "CANCELLED"
      ? job.status
      : "UNKNOWN";

  if (!job.renderedText || job.renderedText.length > 8000) {
    return { ok: false, message: "متن رسید از اندازه مجاز ثبت سرور خارج است" };
  }
  const response = await apiJson<{ id: string }>("/api/v1/finance/print-jobs", {
    method: "POST",
    body: {
      invoice_id: invoiceId,
      workstation_id: job.workstationId.slice(0, 64) || "workstation",
      width_mm: job.widthMm === 58 ? 58 : 80,
      job_kind: kind,
      rendered_text: job.renderedText,
      snapshot: {
        invoiceNumber: job.invoiceNumber,
        patientDisplay: job.patientDisplay,
        clinicName: job.snapshot.clinicName,
        jalaliDate: job.snapshot.jalaliDate,
        courseSessionHint: job.snapshot.courseSessionHint ?? null,
        nextHint: job.snapshot.nextHint ?? null,
        reprintOfJobId: job.snapshot.reprintOfJobId ?? null,
        copyIndex: job.snapshot.copyIndex ?? null,
        widthMm: job.widthMm,
        synthetic: true,
        lines: job.snapshot.lines.map((l) => ({
          description: l.description,
          amountIrr: l.amountIrr,
          quantity: l.quantity,
        })),
        discountIrr: job.snapshot.discountIrr ?? 0,
        totalPayableIrr: job.snapshot.totalPayableIrr,
        paidIrr: job.snapshot.paidIrr ?? 0,
        methodLabel: job.snapshot.methodLabel ?? null,
        financialStatus: job.snapshot.financialStatus ?? null,
      },
      status,
      adapter_mode: "simulated",
      hardware_claim: "none",
      adapter_detail: (job.adapterDetail || "simulated — no physical hardware claim").slice(0, 400),
      parent_job_id: parentJobId,
      batch_id: batchId,
      auto_intent_key: args.autoIntentKey ?? null,
      attempt: job.attempt,
    },
    fallbackMessage: "ثبت کار چاپ در سرور ناموفق بود",
  });

  if (!response.ok) {
    return { ok: false, message: response.message };
  }
  if (!isUuid(response.data.id)) {
    return { ok: false, message: "شناسه ثبت‌شده چاپ در پاسخ سرور معتبر نیست" };
  }
  return { ok: true, serverJobId: response.data.id };
}
