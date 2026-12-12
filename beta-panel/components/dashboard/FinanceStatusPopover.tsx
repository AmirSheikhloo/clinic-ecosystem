"use client";

import { useId, useRef, useState } from "react";
import { useSession } from "@/components/session/SessionProvider";
import { Icon } from "@/components/ui/Icon";
import type { IconName } from "@/components/ui/icon-paths";
import { Popover } from "@/components/ui/Popover";
import { FinancialStatusCell, FinanceStatusContent } from "./FinancialStatusCell";
import { apiJson, buildQuery } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { P } from "@/lib/permissions";
import { readSettlementState } from "@/features/finance/line-settlement";
import type { AppointmentInvoiceDetail, AppointmentInvoiceRow } from "@/features/finance/appointment-finance-types";

type Intent = "view" | "refund" | "pay";
type ReceiptMethod = "CASH" | "POS" | "MANUAL_CARD_TRANSFER";

type Props = {
  appointmentId: string;
  patientId: string;
  code?: string | null;
  draftEligible?: boolean;
  label?: string | null;
  outstandingIrr?: number | null;
  paymentMethodLabel?: string | null;
  financeReviewRequired?: boolean;
  financeReviewReason?: string | null;
  pendingRefundIrr?: number | null;
  canEdit?: boolean;
  canViewDetail?: boolean;
  onChanged?: () => void;
  onOpenDetail?: (intent: Intent, invoiceId?: string, lineId?: string) => void;
};

const receiptMethods: { method: ReceiptMethod; testId: string; label: string; icon: IconName; tone: string }[] = [
  { method: "CASH", testId: "CASH", label: "ثبت دریافت نقدی", icon: "wallet", tone: "green" },
  { method: "POS", testId: "POS", label: "ثبت دریافت با کارت‌خوان", icon: "paymentCard", tone: "blue" },
  { method: "MANUAL_CARD_TRANSFER", testId: "CARD_TO_CARD", label: "ثبت دریافت کارت‌به‌کارت", icon: "paymentCard", tone: "blue" },
];

const quoteMessages: Record<string, string> = {
  PACKAGE_COVERED: "این جلسه در دفتر بسته ثبت شده است.",
  HISTORICAL_PRICE_REQUIRED: "صورتحساب مرتبط یافت نشد. مبلغ توافق‌شده را از سند معتبر بررسی کنید و برای تطبیق به مسئول مالی ارجاع دهید.",
  CANCELLED: "برای نوبت لغوشده صورتحساب جدید صادر نمی‌شود.",
  RECEPTION_GROUP: "صورتحساب این نوبت در گردش پرداخت گروه پذیرش بررسی می‌شود.",
  TARIFF_UNAVAILABLE: "تعرفهٔ فعال این خدمت در دسترس نیست. پیکربندی خدمت را با مسئول مالی بررسی کنید.",
  REFER_TO_FINANCE: "ارتباط صورتحساب یا مجوز ایجاد آن باید توسط مسئول مالی بررسی شود.",
};

export function FinanceStatusPopover({
  appointmentId, patientId, code, draftEligible, label, outstandingIrr, paymentMethodLabel, financeReviewRequired,
  financeReviewReason, pendingRefundIrr, canEdit, canViewDetail, onChanged, onOpenDetail,
}: Props) {
  const { can } = useSession();
  const panelId = useId();
  const anchorRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const accessible = Boolean(canEdit && canViewDetail && onOpenDetail);
  const list = useApiQuery<{ items: AppointmentInvoiceRow[] }>(
    open && accessible
      ? `/api/v1/finance/invoices${buildQuery({ appointment_id: appointmentId, patient_id: patientId, limit: 2 })}`
      : null,
    "بررسی صورتحساب ناموفق بود", revision,
  );
  const links = list.data?.items.filter((invoice) => invoice.patient_id === patientId) ?? [];
  const invoiceId = links.length === 1 ? links[0].id : undefined;
  const invoice = useApiQuery<AppointmentInvoiceDetail>(
    open && invoiceId && !list.refreshing
      ? `/api/v1/finance/invoices/${invoiceId}${buildQuery({ appointment_actions_for: appointmentId })}` : null,
    "بررسی جزئیات صورتحساب ناموفق بود", revision,
  );
  const quote = useApiQuery<{ state: string }>(
    open && accessible && list.data && !links.length && !list.refreshing &&
      can(P.financeInvoiceDraft) && can(P.appointmentsDetails)
      ? `/api/v1/finance/appointments/${appointmentId}/draft-quote${buildQuery({ patient_id: patientId })}` : null,
    "بررسی امکان ایجاد صورتحساب ناموفق بود", revision,
  );
  const verified = invoice.data?.id === invoiceId && invoice.data?.patient_id === patientId ? invoice.data : null;
  const lines = verified?.lines.filter((line) => line.appointment_id === appointmentId && line.line_status === "ACTIVE") ?? [];
  const states = lines.map((line) => ({ line, state: readSettlementState(line, verified!.allocations) }));
  const capabilities = verified?.appointment_actions;
  const refundable = states.find(({ line, state }) => state && state.refundable_irr > 0 &&
    capabilities?.refund_line_ids.includes(line.id));
  const payEnabled = capabilities?.quick_receipt === true && ["PARTIAL", "UNPAID"].includes(code ?? "") &&
    !!states.length && states.every(({ state }) => !!state && !state.pending_irr) &&
    states.some(({ state }) => state && state.payable_irr > state.paid_irr);
  const loading = list.loading || list.refreshing || invoice.loading || invoice.refreshing || quote.loading || quote.refreshing;
  const lookupError = list.error ?? invoice.error ?? quote.error;
  const canOpenInvoice = links.length > 1 || Boolean(verified);
  const packaged = code === "PACKAGE_COVERED" || quote.data?.state === "PACKAGE_COVERED";
  const canCreateDraft = quote.data?.state === "AVAILABLE";

  function close() {
    setOpen(false);
    setError(null);
  }

  function showDetails(intent: Intent, lineId?: string) {
    close();
    onOpenDetail?.(intent, invoiceId, lineId);
  }

  async function applyQuick(method: ReceiptMethod) {
    if (busy || !payEnabled || loading) return;
    setBusy(true);
    setError(null);
    const result = await apiJson(`/api/v1/dashboard/appointments/${appointmentId}/finance-quick`, {
      method: "POST",
      body: { patient_id: patientId, action: method },
      idempotencyKey: `dash-fq-${appointmentId}-${patientId}-${method}-${outstandingIrr ?? "x"}`,
      fallbackMessage: "ثبت دریافت ناموفق بود",
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      setRevision((value) => value + 1);
      return;
    }
    close();
    onChanged?.();
  }

  const financial = { code, draftEligible, label, outstandingIrr, paymentMethodLabel, financeReviewRequired, financeReviewReason, pendingRefundIrr };
  if (!accessible) return <FinancialStatusCell {...financial} />;

  return (
    <div className="ds-finance-popover ds-finance-status-controls" data-testid="finance-status-popover">
      <div ref={anchorRef}>
        <FinanceStatusContent {...financial} menu button={{
          ref: triggerRef, "aria-expanded": open, "aria-controls": panelId,
          "aria-haspopup": "menu", "data-testid": "dashboard-open-finance",
          onClick: () => setOpen((value) => !value),
        }} />
      </div>
      <Popover open={open} onClose={close} anchorRef={anchorRef} returnFocusRef={triggerRef}
        label="اقدامات مالی" role="menu" testId="finance-status-panel" className="ds-finance-popover-panel">
        <div id={panelId}>
          {loading ? <p role="status" className="ds-hint">در حال بررسی صورتحساب و عملیات مجاز…</p> : null}
          {!loading && lookupError ? (
            <button type="button" role="menuitem" className="ds-finance-quick-option"
              onClick={() => setRevision((value) => value + 1)}>
              <Icon name="refresh" size="sm" /> بررسی دوبارهٔ اطلاعات مالی
            </button>
          ) : null}
          {!loading && !lookupError ? (
            <>
              {payEnabled ? receiptMethods.filter(({ method }) => method !== "MANUAL_CARD_TRANSFER" || capabilities?.manual_card_receipt)
                .map(({ method, testId, label, icon, tone }) => (
                  <button key={method} type="button" role="menuitem" className="ds-finance-quick-option"
                    disabled={busy} data-testid={`finance-quick-${testId}`} onClick={() => void applyQuick(method)}>
                    <span className="ds-menu-icon" data-tone={tone}><Icon name={icon} size="md" /></span>{label}
                  </button>
                )) : null}
              {refundable ? (
                <button type="button" role="menuitem" className="ds-finance-quick-option" disabled={busy}
                  data-testid="finance-quick-REFUND" onClick={() => showDetails("refund", refundable.line.id)}>
                  <span className="ds-menu-icon" data-tone="red"><Icon name="refresh" size="md" /></span>
                  {refundable.state?.pending_irr ? "ثبت بازپرداخت باقی‌مانده…" : "بازپرداخت وجه…"}
                </button>
              ) : null}
              {canOpenInvoice || canCreateDraft || packaged ? (
                <button type="button" role="menuitem" className="ds-finance-quick-option" disabled={busy}
                  data-testid="finance-quick-MORE" onClick={() => showDetails("view")}>
                  <span className="ds-menu-icon" data-tone="purple"><Icon name="list" size="md" /></span>
                  {packaged ? "مشاهدهٔ پوشش بسته درمان…" : canCreateDraft ? "ایجاد پیش‌نویس صورتحساب…" : verified?.status === "DRAFT" ? "باز کردن پیش‌نویس صورتحساب…" : "مشاهدهٔ صورتحساب و تراکنش‌ها…"}
                </button>
              ) : (
                <p className="ds-hint p-2" data-testid="finance-quick-resolution">
                  {quoteMessages[quote.data?.state ?? ""] ?? (code === "NO_INVOICE"
                    ? "این نوبت هنوز صورتحساب ندارد. دریافت وجه از این منو در دسترس نیست."
                    : "صورتحساب قابل مشاهده‌ای در محدودهٔ دسترسی شما یافت نشد. برای بررسی به مسئول مالی ارجاع دهید.")}
                </p>
              )}
              {capabilities?.shift_closed && states.some(({ state }) => state &&
                (state.payable_irr > state.paid_irr || state.refundable_irr > 0)) ? (
                <p className="ds-hint p-2">برای ثبت دریافت یا بازپرداخت، صندوق این بخش باید شیفت باز داشته باشد.</p>
              ) : null}
            </>
          ) : null}
          {error ? <p className="mt-2 text-xs text-[var(--ds-danger)]" role="alert">{error}</p> : null}
        </div>
      </Popover>
    </div>
  );
}
