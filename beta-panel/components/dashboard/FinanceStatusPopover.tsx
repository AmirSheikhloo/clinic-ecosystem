"use client";

import { useId, useRef, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { Popover } from "@/components/ui/Popover";
import { financeTone, financeStatusIcon } from "@/lib/format/finance-presentation";
import { financialStatusFa } from "@/lib/format/operational-status";
import { formatToman } from "@/lib/format/money";
import { apiJson } from "@/lib/api";

export type FinanceQuickMethod = "CASH" | "POS" | "CARD_TO_CARD" | "REFUND" | "MORE";

type Props = {
  appointmentId: string;
  patientId: string;
  code?: string | null;
  label?: string | null;
  outstandingIrr?: number | null;
  paymentMethodLabel?: string | null;
  financeReviewRequired?: boolean;
  canEdit?: boolean;
  canRecordReceipt?: boolean;
  canRefund?: boolean;
  canViewDetail?: boolean;
  onChanged?: () => void;
  onOpenDetail?: (intent?: "view" | "refund" | "pay") => void;
};

const METHOD_FA: Record<string, string> = {
  CASH: "نقدی",
  POS: "دستگاه پوز",
  CARD_TO_CARD: "کارت‌به‌کارت",
  MANUAL_CARD_TRANSFER: "کارت‌به‌کارت (ثبت دستی)",
  UNPAID: "پرداخت‌نشده",
  REFUND: "عودت وجه",
};

/**
 * Compact finance status control. Complex refund/adjust flows open the shared
 * left-side finance drawer — never an oversized inline form.
 */
export function FinanceStatusPopover({
  appointmentId,
  patientId,
  code,
  label,
  outstandingIrr,
  paymentMethodLabel,
  financeReviewRequired,
  canEdit,
  canRecordReceipt = true,
  canRefund = true,
  canViewDetail = true,
  onChanged,
  onOpenDetail,
}: Props) {
  const panelId = useId();
  const triggerWrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const text = label && !/^[A-Z_]+$/.test(label) ? label : financialStatusFa(code ?? label);
  const outstanding = typeof outstandingIrr === "number" ? outstandingIrr : null;
  const canPayQuick = !!canRecordReceipt;
  const refundStatus =
    code === "FULL_REFUND" || code === "PARTIAL_REFUND" || code === "REFUND_PENDING" || text.includes("عودت");
  // After refund, outstanding can reopen as UNPAID — never quick-pay; drawer enforces history.
  const payEnabled = (outstanding ?? 0) > 0 && !refundStatus;

  function openDrawer(intent: "view" | "refund" | "pay" = "view") {
    setOpen(false);
    onOpenDetail?.(intent);
  }

  async function applyQuick(method: "CASH" | "POS" | "MANUAL_CARD_TRANSFER") {
    if (busy || !canPayQuick || !payEnabled) return;
    setBusy(true);
    setError(null);
    const result = await apiJson(`/api/v1/dashboard/appointments/${appointmentId}/finance-quick`, {
      method: "POST",
      body: {
        patient_id: patientId,
        action: method,
      },
      idempotencyKey: `dash-fq-${appointmentId}-${patientId}-${method}-${outstandingIrr ?? "x"}`,
      fallbackMessage: "ثبت وضعیت مالی ناموفق بود",
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.message || "ثبت وضعیت مالی ناموفق بود");
      return;
    }
    setOpen(false);
    onChanged?.();
  }

  const methodLine = paymentMethodLabel || (code && METHOD_FA[code]) || null;

  const body = (
    <span className="ds-finance-cell" data-testid="finance-status-cell">
      <span data-finance-tone={financeTone(code)} className="ds-finance-status-label inline-flex items-center gap-1 rounded-full px-2 py-1"><Icon name={financeStatusIcon(code)} size="sm" />{text}{canEdit ? <Icon name="chevronDown" size="sm" /> : null}</span>
      {methodLine && methodLine !== text ? <span className="ds-finance-method">{methodLine}</span> : null}
      {outstanding != null && outstanding > 0 ? (
        <span className="ltr-isolate ds-finance-outstanding" dir="ltr">
          مانده {formatToman(outstanding)} تومان
        </span>
      ) : null}
      {financeReviewRequired ? (
        <span className="ds-finance-review-warn" data-testid="finance-review-warn">
          نیازمند بررسی مالی
        </span>
      ) : null}
    </span>
  );

  if (!canEdit) {
    return <span className="ds-finance-readonly">{body}</span>;
  }

  return (
    <div className="ds-finance-popover" data-testid="finance-status-popover">
      <div ref={triggerWrapRef}>
        <button
          ref={triggerRef}
          type="button"
          className="ds-finance-cell-btn is-editable"
          aria-expanded={open}
          aria-controls={panelId}
          aria-haspopup="menu"
          data-testid="dashboard-open-finance"
          onClick={() => setOpen((v) => !v)}
        >
          {body}
        </button>
      </div>
      <Popover
        open={open}
        onClose={() => {
          setOpen(false);
          setError(null);
        }}
        anchorRef={triggerWrapRef}
        returnFocusRef={triggerRef}
        label="اقدامات مالی"
        role="menu"
        testId="finance-status-panel"
        className="ds-finance-popover-panel"
      >
        <div id={panelId}>
          <p className="mb-2 text-xs font-medium text-[var(--ds-heading)]">
            {refundStatus
              ? "پس از استرداد، دریافت سریع غیرفعال است — از جزئیات مالی استفاده کنید"
              : payEnabled
                ? "ثبت دریافتِ مانده نوبت"
                : outstanding === 0
                  ? "این نوبت مانده‌ای برای دریافت ندارد"
                  : "صورتحساب یا مانده این نوبت مشخص نیست؛ جزئیات مالی را بررسی کنید"}
          </p>
          {canPayQuick ? (
            <>
              <button
                type="button"
                role="menuitem"
                className={`ds-finance-quick-option${!payEnabled ? " is-disabled" : ""}`}
                disabled={busy || !payEnabled}
                data-testid="finance-quick-CASH"
                title={
                  refundStatus
                    ? "پس از استرداد از جزئیات مالی استفاده کنید"
                    : payEnabled
                      ? undefined
                      : "مانده‌ای برای این نوبت نیست"
                }
                onClick={() => void applyQuick("CASH")}
              >
                <span className="ds-menu-icon" data-tone="green"><Icon name="wallet" size="md" /></span> ثبت دریافت نقدی
              </button>
              <button
                type="button"
                role="menuitem"
                className={`ds-finance-quick-option${!payEnabled ? " is-disabled" : ""}`}
                disabled={busy || !payEnabled}
                data-testid="finance-quick-POS"
                title={
                  refundStatus
                    ? "پس از استرداد از جزئیات مالی استفاده کنید"
                    : payEnabled
                      ? undefined
                      : "مانده‌ای برای این نوبت نیست"
                }
                onClick={() => void applyQuick("POS")}
              >
                <span className="ds-menu-icon" data-tone="blue"><Icon name="paymentCard" size="md" /></span> ثبت دریافت با پوز
              </button>
            </>
          ) : null}
          {canPayQuick ? (
            <button type="button" role="menuitem"
              className={`ds-finance-quick-option${!payEnabled ? " is-disabled" : ""}`}
              disabled={busy || !payEnabled} data-testid="finance-quick-CARD_TO_CARD"
              title="ثبت دستی دریافت وجه؛ بدون استعلام بانک"
              onClick={() => void applyQuick("MANUAL_CARD_TRANSFER")}>
              <span className="ds-menu-icon" data-tone="blue"><Icon name="paymentCard" size="md" /></span> ثبت دریافت کارت‌به‌کارت
            </button>
          ) : null}
          {canRefund && canViewDetail && onOpenDetail ? (
            <button
              type="button"
              role="menuitem"
              className="ds-finance-quick-option"
              disabled={busy || code === "NO_PAYMENT"}
              title={code === "NO_PAYMENT" ? "برای این نوبت پرداخت مرتبطی ثبت نشده است" : undefined}
              data-testid="finance-quick-REFUND"
              onClick={() => openDrawer("refund")}
            >
              <span className="ds-menu-icon" data-tone="red"><Icon name="refresh" size="md" /></span> استرداد وجه…
            </button>
          ) : null}
          {canViewDetail && onOpenDetail ? <button
            type="button"
            role="menuitem"
            className="ds-finance-quick-option"
            disabled={busy}
            data-testid="finance-quick-MORE"
            onClick={() => openDrawer("view")}
          >
            <span className="ds-menu-icon" data-tone="purple"><Icon name="list" size="md" /></span> جزئیات مالی و صورتحساب…
          </button> : null}
          {error ? (
            <p className="mt-2 text-xs text-[var(--ds-danger)]" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </Popover>
    </div>
  );
}
