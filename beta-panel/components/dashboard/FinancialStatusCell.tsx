"use client";

import type { ComponentPropsWithRef } from "react";
import { IconTooltip } from "@/components/ui/IconTooltip";
import { formatToman } from "@/lib/format/money";
import { financeTone, financeStatusIcon } from "@/lib/format/finance-presentation";
import { Icon } from "@/components/ui/Icon";
import { financialStatusFa } from "@/lib/format/operational-status";

type StatusProps = {
  code?: string | null;
  draftEligible?: boolean;
  label?: string | null;
  outstandingIrr?: number | null;
  paymentMethodLabel?: string | null;
  pendingRefundIrr?: number | null;
  financeReviewRequired?: boolean;
  financeReviewReason?: string | null;
};

export function FinanceStatusContent({
  code, label, draftEligible, outstandingIrr, paymentMethodLabel, pendingRefundIrr,
  financeReviewRequired, financeReviewReason, menu, button,
}: StatusProps & { menu?: boolean; button?: ComponentPropsWithRef<"button"> & { "data-testid": string } }) {
  const status = code ?? label;
  const agreement = code === "INVOICE_REQUIRED";
  const text = agreement ? (draftEligible ? "نیازمند صدور" : "مبلغ توافق‌شده") : financialStatusFa(status);
  const agreementHelp = draftEligible
    ? "مبلغ توافق‌شده ثبت شده و هنوز صورتحسابی صادر نشده است. این وضعیت نشان‌دهندهٔ بدهی یا دریافت وجه نیست."
    : "مبلغ توافق‌شده ثبت شده است. امکان صدور صورتحساب از این نما تأیید نشده است.";
  const refund = code === "REFUND_PENDING" && typeof pendingRefundIrr === "number" && pendingRefundIrr > 0;
  const balance = ![null, undefined, "UNKNOWN", "NONE", "REFUND_PENDING"].includes(code)
    && typeof outstandingIrr === "number" && outstandingIrr > 0;
  const method = code === "PAID" && !balance && paymentMethodLabel;
  const warning = (status === "UNKNOWN" || status === "FINANCE_REVIEW" || financeReviewRequired) ? financeReviewReason?.trim() : "";
  const showStatusIcon = !agreement && !warning && !["UNKNOWN", "NONE", "NO_INVOICE"].includes(status ?? "NONE");
  const title = (
    <>
      {showStatusIcon ? <Icon name={financeStatusIcon(code)} size="sm" /> : null}
      {text}
      {menu ? <Icon name="chevronDown" size="sm" /> : null}
    </>
  );
  return (
    <span className="ds-finance-cell" data-testid="finance-status-cell">
      <span data-finance-tone={financeTone(code)} className="ds-finance-status-label"
        data-editable={button ? "true" : undefined} data-open={button?.["aria-expanded"] ? "true" : undefined}>
        {button ? <button type="button" className="ds-finance-cell-btn is-editable" {...button}>{title}</button>
          : <span className="ds-finance-status-text">{title}</span>}
        {agreement ? <IconTooltip className="ds-finance-review-trigger ds-finance-agreement-trigger"
          aria-label="توضیح مبلغ توافق‌شده" icon="info" tone={warning ? "warning" : "info"}
          {...(warning ? { "data-testid": "finance-review-warn" } : {})}
          tooltipTestId="finance-agreement-tooltip"
          description={warning ? `${agreementHelp} ${warning}` : agreementHelp} /> : null}
        {!agreement && warning ? (
          <IconTooltip className="ds-finance-review-trigger" data-testid="finance-review-warn"
            aria-label="نیازمند بررسی مالی" icon="alert" tone="warning"
            tooltipTestId="finance-review-tooltip" description={warning} />
        ) : null}
      </span>
      {refund ? (
        <span className="ds-finance-outstanding">بازپرداخت <bdi dir="ltr">{formatToman(pendingRefundIrr)}</bdi> تومان</span>
      ) : balance ? (
        <span className="ds-finance-outstanding" data-testid="finance-cell-outstanding">
          مانده <bdi dir="ltr">{formatToman(outstandingIrr)}</bdi> تومان
        </span>
      ) : method ? <span className="ds-finance-method">{method}</span> : null}
    </span>
  );
}

export function FinancialStatusCell({
  onOpen, canOpen, ...status
}: StatusProps & { onOpen?: () => void; canOpen?: boolean }) {
  return (
    <FinanceStatusContent {...status} button={canOpen && onOpen ? {
      "data-testid": "dashboard-open-finance",
      onClick: onOpen,
    } : undefined} />
  );
}
