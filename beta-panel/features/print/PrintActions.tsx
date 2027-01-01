"use client";

import { useMemo, useRef, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { apiJson } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { financialStatusFa } from "@/lib/format/operational-status";
import { formatTehran } from "@/lib/tehran";
import { createPrintJobStore, reprintJob, submitBatchPrintJobs, submitPrintJob } from "./printJobs";
import { isUuid, persistServerPrintJob } from "./persistPrintJob";
import type { ThermalReceiptInput, ThermalWidth } from "./thermalReceipt";
import {
  updateWorkstationPrinterProfile,
  loadWorkstationPrinterProfile,
  markDisconnected,
  markEnrolledAfterTestPrint,
  saveWorkstationPrinterProfile,
  type WorkstationPrinterProfile,
} from "./workstationPrinter";

export type PrintableInvoiceRef = {
  clinicName?: string; showSoftwareName?:boolean;
  invoiceId: string;
  invoiceNumber: string;
  patientDisplay: string;
  jalaliDate: string;
  lines: Array<{ description: string; amountIrr: number; quantity?: number }>;
  discountIrr?: number;
  totalPayableIrr: number;
  paidIrr?: number;
  methodLabel?: string;
  financialStatus?: string;
  courseSessionHint?: string;
  nextHint?: string;
};

type SnapshotResponse = {
  clinic_name?:string; show_software_name?:boolean;
  invoice_id: string;
  invoice_number: string;
  jalali_date: string;
  patient_display: string;
  lines: Array<{ description: string; amount_irr: number; quantity_scaled?: number }>;
  discount_irr: number;
  total_payable_irr: number;
  paid_irr: number;
  method_label: string | null;
  financial_status: string;
  course_session_hint: string | null;
  next_suggested_hint: string | null;
  synthetic: boolean;
};

type InvoiceReference = Pick<PrintableInvoiceRef, "invoiceId" | "invoiceNumber"> | PrintableInvoiceRef;
/** Server snapshot required by default; local fixtures must provide the full snapshot. */
type Props = { invoices: InvoiceReference[]; preferServerSnapshot?: true }
  | { invoices: PrintableInvoiceRef[]; preferServerSnapshot: false };

function toThermalInput(
  inv: PrintableInvoiceRef,
  widthMm: ThermalWidth,
  extras?: Partial<ThermalReceiptInput>,
): ThermalReceiptInput {
  return {
    clinicName: inv.clinicName??"مرکز درمانی",
    showSoftwareName:inv.showSoftwareName,
    invoiceNumber: inv.invoiceNumber,
    jalaliDate: inv.jalaliDate,
    patientDisplay: inv.patientDisplay,
    lines: inv.lines,
    discountIrr: inv.discountIrr,
    totalPayableIrr: inv.totalPayableIrr,
    paidIrr: inv.paidIrr,
    methodLabel: inv.methodLabel,
    financialStatus: inv.financialStatus,
    courseSessionHint: inv.courseSessionHint,
    nextHint: inv.nextHint,
    widthMm,
    synthetic: true,
    ...extras,
  };
}

class PrintUiError extends Error {}

async function fetchServerSnapshot(invoiceId: string): Promise<PrintableInvoiceRef> {
  const response = await apiJson<SnapshotResponse>(
    `/api/v1/finance/invoices/${invoiceId}/print-snapshot`,
    { fallbackMessage: "بازیابی تصویر ثابت فاکتور ناموفق بود" },
  );
  if (!response.ok) throw new PrintUiError(response.message);
  const s = response.data;
  if (s.invoice_id !== invoiceId || !Array.isArray(s.lines)) {
    throw new PrintUiError("تصویر صورتحساب با شناسه مورد انتظار هم‌خوان نیست");
  }
  return {
    clinicName:s.clinic_name, showSoftwareName:s.show_software_name,
    invoiceId: s.invoice_id,
    invoiceNumber: s.invoice_number,
    jalaliDate: s.jalali_date,
    patientDisplay: s.patient_display,
    lines: s.lines.map((l) => ({
      description: l.description,
      amountIrr: l.amount_irr,
      quantity: l.quantity_scaled,
    })),
    discountIrr: s.discount_irr,
    totalPayableIrr: s.total_payable_irr,
    paidIrr: s.paid_irr,
    methodLabel: s.method_label ?? undefined,
    financialStatus: financialStatusFa(s.financial_status),
    courseSessionHint: s.course_session_hint ?? undefined,
    nextHint: s.next_suggested_hint ?? undefined,
  };
}

/** Thermal print / reprint / batch / workstation enrollment — no checkout mutation. */
export function PrintActions(props: Props) {
  // Reprint references and previews are local to the supplied invoice set.
  return <PrintActionsContent key={props.invoices.map((invoice) => invoice.invoiceId).join("|")} {...props} />;
}

function PrintActionsContent({ invoices, preferServerSnapshot = true }: Props) {
  const storeRef = useRef(createPrintJobStore());
  const [profile, setProfile] = useState<WorkstationPrinterProfile>(() =>
    loadWorkstationPrinterProfile(),
  );
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const actionLock = useRef(false);
  const [lastReceipt, setLastReceipt] = useState<{ localId: string; serverId: string | null } | null>(null);
  const [persistWarning, setPersistWarning] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [historyTick, setHistoryTick] = useState(0);
  const [selectedHistoryId, setSelectedHistoryId] = useState("");
  const historyInvoices = invoices.filter((invoice) => isUuid(invoice.invoiceId));
  const historyInvoiceId = historyInvoices.find((invoice) => invoice.invoiceId === selectedHistoryId)?.invoiceId
    ?? historyInvoices[0]?.invoiceId ?? null;
  const history = useApiQuery<{ items: Array<{ id: string; job_kind: string; status: string; created_at_utc: string }> }>(
    historyInvoiceId ? `/api/v1/finance/invoices/${historyInvoiceId}/print-jobs` : null,
    "بارگذاری سابقه چاپ ناموفق بود",
    historyTick,
  );
  const serverHistory = history.data?.items ?? [];

  const enrolled = profile.health === "ENROLLED" && Boolean(profile.printerName.trim());

  const widthLabel = useMemo(
    () => (profile.widthMm === 58 ? "58 میلی‌متر" : "80 میلی‌متر (پیش‌فرض)"),
    [profile.widthMm],
  );

  async function resolveInvoice(inv: InvoiceReference): Promise<PrintableInvoiceRef> {
    if (!preferServerSnapshot && "lines" in inv) return inv;
    if (!isUuid(inv.invoiceId)) throw new PrintUiError("شناسه صورتحساب معتبر نیست");
    return fetchServerSnapshot(inv.invoiceId);
  }

  async function withPrintAction(action: () => Promise<void>) {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy(true);
    setError(null);
    setMessage(null);
    setPersistWarning(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof PrintUiError
        ? err.message
        : "آماده‌سازی رسید ناموفق بود؛ پرداخت یا صورتحساب تغییر نکرده است");
    } finally {
      actionLock.current = false;
      setBusy(false);
    }
  }

  async function maybePersist(
    job: Awaited<ReturnType<typeof submitPrintJob>>,
    opts?: { batchId?: string | null; parentJobId?: string | null },
  ): Promise<string | null> {
    if (job.status !== "SPOOLED") return null;
    const persisted = await persistServerPrintJob({ job, ...opts });
    if (persisted.ok) {
      setHistoryTick((v) => v + 1);
      return persisted.serverJobId;
    }
    setPersistWarning(persisted.message);
    return null;
  }

  const JOB_KIND_FA: Record<string, string> = {
    RECEIPT: "رسید",
    TEST: "آزمایشی",
    BATCH_ITEM: "دسته‌ای",
    REPRINT: "چاپ مجدد",
  };
  const JOB_STATUS_FA: Record<string, string> = {
    QUEUED: "در صف",
    SPOOLED: "ارسال‌شده",
    PRINTED: "چاپ‌شده",
    FAILED: "ناموفق",
    UNKNOWN: "نامشخص",
    CANCELLED: "لغوشده",
  };

  function runTestPrint() {
    return withPrintAction(async () => {
      const testSnapshot = toThermalInput(
        {
          invoiceId: "test",
          invoiceNumber: "TEST",
          jalaliDate: "—",
          patientDisplay: "آزمایش چاپ",
          lines: [{ description: "چاپ آزمایشی", amountIrr: 0 }],
          totalPayableIrr: 0,
          financialStatus: "آزمایشی",
        },
        profile.widthMm,
      );
      const job = await submitPrintJob({
        store: storeRef.current,
        snapshot: testSnapshot,
        invoiceId: "test",
        workstationId: profile.workstationId,
        kind: "TEST",
        scenario: profile.printerName.trim() ? "success" : "disconnected",
      });
      setPreview(job.renderedText);
      const serverId = await maybePersist(job);
      // A test job never replaces the receipt reprint anchor.
      if (job.status === "SPOOLED") {
        const next = markEnrolledAfterTestPrint(profile, job.jobId);
        saveWorkstationPrinterProfile(next);
        setProfile(next);
        setMessage(serverId
          ? `چاپ آزمایشی موفق (شبیه‌سازی) · سرور ${serverId}`
          : `چاپ آزمایشی موفق (شبیه‌سازی محلی) · کار ${job.jobId}`);
      } else {
        const next = markDisconnected(profile);
        saveWorkstationPrinterProfile(next);
        setProfile(next);
        setError(job.adapterDetail);
      }
    });
  }

  function printOne(inv: InvoiceReference) {
    return withPrintAction(async () => {
      if (!enrolled) throw new PrintUiError("ابتدا چاپ آزمایشی را انجام دهید");
      const resolved = await resolveInvoice(inv);
      const job = await submitPrintJob({
        store: storeRef.current,
        snapshot: toThermalInput(resolved, profile.widthMm),
        invoiceId: resolved.invoiceId,
        workstationId: profile.workstationId,
        kind: "RECEIPT",
        // An explicit click is not an automatic-print intent.
        scenario: "success",
      });
      setPreview(job.renderedText);
      if (job.status !== "SPOOLED") {
        setError(job.adapterDetail);
        return;
      }
      const serverId = await maybePersist(job);
      setLastReceipt({ localId: job.jobId, serverId });
      setMessage(serverId
        ? `چاپ شبیه‌سازی‌شده ثبت شد · سرور ${serverId} — بدون تغییر مالی`
        : `چاپ شبیه‌سازی‌شده فقط محلی · ${job.jobId} — بدون تغییر مالی`);
    });
  }

  function printAll() {
    return withPrintAction(async () => {
      if (!enrolled) throw new PrintUiError("ابتدا چاپ آزمایشی را انجام دهید");
      // Resolve and validate every snapshot before spooling any receipt.
      const resolved = await Promise.all(invoices.map(resolveInvoice));
      const { batchId, jobs } = await submitBatchPrintJobs(
        storeRef.current,
        resolved.map((inv) => ({
          snapshot: toThermalInput(inv, profile.widthMm),
          invoiceId: inv.invoiceId,
          workstationId: profile.workstationId,
        })),
        "success",
      );
      setPreview(jobs.map((j) => j.renderedText).join("\n\n=== برش ===\n\n"));
      const serverBatchId = crypto.randomUUID();
      let persisted = 0;
      let spooled = 0;
      let last: { localId: string; serverId: string | null } | null = null;
      for (const job of jobs) {
        if (job.status !== "SPOOLED") continue;
        spooled += 1;
        const serverId = await maybePersist(job, { batchId: serverBatchId });
        if (serverId) persisted += 1;
        last = { localId: job.jobId, serverId };
      }
      if (last) setLastReceipt(last);
      if (spooled !== jobs.length) {
        setError(`دسته ${batchId}: ${jobs.length - spooled} مورد ناموفق — پرداخت تکرار نشده`);
      }
      setMessage(`چاپ شبیه‌سازی‌شده: ${spooled}/${jobs.length} · ثبت سرور: ${persisted}/${jobs.length}`);
    });
  }

  function doReprint() {
    return withPrintAction(async () => {
      if (!enrolled || !lastReceipt) return;
      const job = await reprintJob(storeRef.current, lastReceipt.localId);
      setPreview(job.renderedText);
      if (job.status !== "SPOOLED") {
        setError(job.adapterDetail || "چاپ مجدد ناموفق بود");
        return;
      }
      const serverId = lastReceipt.serverId
        ? await maybePersist(job, { parentJobId: lastReceipt.serverId })
        : null;
      if (!lastReceipt.serverId) {
        setPersistWarning("رسید اصلی در سرور ثبت نشده است؛ چاپ مجدد فقط محلی است.");
      }
      setLastReceipt({ localId: job.jobId, serverId });
      setMessage(serverId
        ? `چاپ مجدد شبیه‌سازی‌شده از تصویر ثابت · سرور ${serverId} — صندوق دست‌نخورده`
        : `چاپ مجدد شبیه‌سازی‌شده فقط محلی · ${job.jobId} — صندوق دست‌نخورده`);
    });
  }

  function updateProfile(patch: Partial<WorkstationPrinterProfile>) {
    if (actionLock.current) return;
    const next = updateWorkstationPrinterProfile(profile, patch);
    saveWorkstationPrinterProfile(next);
    setProfile(next);
    if (next.health !== "ENROLLED") {
      setMessage(null);
    }
  }

  if (invoices.length === 0) return null;

  return (
    <section
      className="space-y-3 rounded-[var(--ds-radius-md)] border border-[var(--ds-border)] p-3"
      data-testid="print-actions"
      aria-label="چاپ حرارتی"
    >
      <div>
        <h3 className="text-sm font-semibold">چاپ رسید حرارتی</h3>
        <p className="ds-hint text-xs">
          عرض {widthLabel} · آداپتر شبیه‌سازی‌شده · چاپ مجدد پرداخت را تکرار نمی‌کند
          {profile.autoPrintAfterCommit ? " · ترجیح چاپ خودکار ذخیره شده؛ اجرای خودکار در این نسخه فعال نیست" : ""}
        </p>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block text-xs">
          نام چاپگر ایستگاه
          <input
            className="ds-input mt-1"
            value={profile.printerName}
            onChange={(e) => updateProfile({ printerName: e.target.value })}
            data-testid="printer-name"
            disabled={busy}
            placeholder="Simulated Thermal"
          />
        </label>
        <SelectMenu
          label="عرض رول"
          value={String(profile.widthMm)}
          onChange={(value) => updateProfile({ widthMm: value === "58" ? 58 : 80 })}
          options={[{ value: "80", label: "80 میلی‌متر (پیش‌فرض)" }, { value: "58", label: "58 میلی‌متر" }]}
          disabled={busy}
          testId="printer-width"
        />
      </div>

      <label className="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={profile.autoPrintAfterCommit}
          onChange={(e) => updateProfile({ autoPrintAfterCommit: e.target.checked })}
          data-testid="printer-auto"
          disabled={busy}
        />
        ذخیره ترجیح چاپ خودکار (فعلاً غیرفعال در نسخه آزمایشی)
      </label>

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={() => void runTestPrint()}
          data-testid="printer-test"
        >
          ثبت و چاپ آزمایشی
        </Button>
        <Button
          type="button"
          variant="primary"
          disabled={busy || !enrolled}
          title={!enrolled ? "ابتدا چاپ آزمایشی را با موفقیت انجام دهید" : undefined}
          onClick={() => void printOne(invoices[0])}
          data-testid="printer-print"
        >
          چاپ
        </Button>
        {invoices.length > 1 ? (
          <Button
            type="button"
            variant="primary"
            disabled={busy || !enrolled}
            title={!enrolled ? "ابتدا چاپ آزمایشی را با موفقیت انجام دهید" : undefined}
            onClick={() => void printAll()}
            data-testid="printer-print-all"
          >
            چاپ همه
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          disabled={busy || !enrolled || !lastReceipt}
          title={!lastReceipt ? "پس از چاپ موفق رسید، چاپ مجدد فعال می‌شود" : !enrolled ? "ابتدا چاپ آزمایشی را انجام دهید" : undefined}
          onClick={() => void doReprint()}
          data-testid="printer-reprint"
        >
          چاپ مجدد
        </Button>
      </div>

      {!enrolled ? (
        <p className="ds-hint text-xs" data-testid="printer-enroll-hint">
          ابتدا چاپ آزمایشی را با موفقیت انجام دهید تا چاپ عادی بدون دیالوگ دستگاه مجاز شود.
        </p>
      ) : null}

      {historyInvoiceId ? (
        <section className="space-y-2 border-t border-[var(--ds-border)] pt-3" aria-label="تاریخچه چاپ">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-semibold">تاریخچه چاپ</h4>
            <Button variant="ghost" size="sm" icon="refresh" onClick={history.reload} disabled={history.loading || history.refreshing} data-testid="printer-history-refresh">به‌روزرسانی</Button>
          </div>
          {historyInvoices.length > 1 ? (
            <SelectMenu
              label="صورتحساب"
              value={historyInvoiceId}
              onChange={setSelectedHistoryId}
              options={historyInvoices.map((invoice) => ({ value: invoice.invoiceId, label: invoice.invoiceNumber }))}
              testId="printer-history-invoice"
              disabled={busy}
            />
          ) : null}
          {history.loading || history.refreshing ? <p role="status" className="ds-hint">در حال دریافت تاریخچه چاپ…</p> : null}
          {history.error ? <Alert testId="printer-history-error">{history.error.message}</Alert> : null}
          {!history.loading && !history.refreshing && !history.error && serverHistory.length === 0 ? <p className="ds-hint" data-testid="printer-history-empty">سابقه چاپ ثبت‌شده‌ای برای این صورتحساب وجود ندارد.</p> : null}
          {!history.error && serverHistory.length > 0 ? (
        <ul className="space-y-1 text-xs text-[var(--ds-text-muted)]" data-testid="printer-server-history">
          {serverHistory.map((job) => (
            <li key={job.id} className="flex flex-wrap gap-2 tabular-nums">
              <span>{JOB_KIND_FA[job.job_kind] ?? "چاپ"}</span>
              <span>· {JOB_STATUS_FA[job.status] ?? "نامشخص"}</span>
              <span className="truncate" title={job.id}>
                · {job.created_at_utc ? formatTehran(job.created_at_utc) : "—"}
              </span>
            </li>
          ))}
        </ul>
          ) : null}
        </section>
      ) : null}

      {message ? (
        <p role="status" className={`text-xs ${persistWarning ? "text-[var(--ds-warning)]" : "text-[var(--ds-success)]"}`} data-testid="printer-status">
          {message}
        </p>
      ) : null}
      {persistWarning ? <Alert tone="warn" testId="printer-persistence-warning">ثبت در سرور تأیید نشد: {persistWarning} — پرداخت تغییر نکرده است.</Alert> : null}
      {error ? <Alert testId="printer-error">{error}</Alert> : null}
      {preview ? (
        <pre
          className="max-h-48 overflow-auto rounded bg-[var(--ds-surface-muted)] p-2 text-[11px] leading-relaxed"
          dir="rtl"
          data-testid="printer-preview"
        >
          {preview}
        </pre>
      ) : null}
    </section>
  );
}
