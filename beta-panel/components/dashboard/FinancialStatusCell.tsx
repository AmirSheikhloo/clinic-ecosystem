"use client";

import { useState, type ComponentPropsWithRef } from "react";
import {
  autoUpdate, flip, FloatingPortal, offset, shift, useClick, useDismiss, useFloating,
  useHover, useInteractions, useRole,
} from "@floating-ui/react";
import { formatToman } from "@/lib/format/money";
import { financeTone, financeStatusIcon } from "@/lib/format/finance-presentation";
import { Icon } from "@/components/ui/Icon";
import { financialStatusFa } from "@/lib/format/operational-status";

type StatusProps = {
  code?: string | null;
  label?: string | null;
  outstandingIrr?: number | null;
  paymentMethodLabel?: string | null;
  pendingRefundIrr?: number | null;
  financeReviewRequired?: boolean;
  financeReviewReason?: string | null;
};

export function FinanceStatusContent({
  code, label, outstandingIrr, paymentMethodLabel, pendingRefundIrr,
  financeReviewRequired, financeReviewReason, menu, button,
}: StatusProps & { menu?: boolean; button?: ComponentPropsWithRef<"button"> & { "data-testid": string } }) {
  const status = code ?? label;
  const text = financialStatusFa(status);
  const refund = code === "REFUND_PENDING" && typeof pendingRefundIrr === "number" && pendingRefundIrr > 0;
  const balance = ![null, undefined, "UNKNOWN", "NONE", "REFUND_PENDING"].includes(code)
    && typeof outstandingIrr === "number" && outstandingIrr > 0;
  const method = code === "PAID" && !balance && paymentMethodLabel;
  const showWarning = status === "UNKNOWN" || Boolean(financeReviewRequired);
  const title = (
    <>
      {!showWarning ? <Icon name={financeStatusIcon(code)} size="sm" /> : null}
      {text}
      {menu ? <Icon name="chevronDown" size="sm" /> : null}
    </>
  );
  return (
    <span className="ds-finance-cell" data-testid="finance-status-cell">
      <span data-finance-tone={financeTone(code)} className="ds-finance-status-label">
        {button ? <button type="button" className="ds-finance-cell-btn is-editable" {...button}>{title}</button>
          : <span className="ds-finance-status-text">{title}</span>}
        {showWarning ? <FinanceReviewWarning code={code} reason={financeReviewReason} /> : null}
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

function FinanceReviewWarning({ code, reason: detail }: Pick<StatusProps, "code"> & {reason?: string | null}) {
  const [open, setOpen] = useState(false);
  const { refs, floatingStyles, context } = useFloating({
    open, onOpenChange: setOpen, strategy: "fixed", whileElementsMounted: autoUpdate,
    middleware: [offset(6), flip(), shift({ padding: 8 })],
  });
  const hover = useHover(context, { mouseOnly: true });
  const click = useClick(context, { toggle: false, ignoreMouse: false });
  const dismiss = useDismiss(context);
  const role = useRole(context, { role: "tooltip" });
  const { getReferenceProps, getFloatingProps } = useInteractions([hover, click, dismiss, role]);
  const reason = detail || (code === "UNPAID"
    ? "خدمت انجام شده و دریافت بابت این صورتحساب ثبت نشده است."
    : code === "REFUND_PENDING"
      ? "برای این نوبت هم ماندهٔ صورتحساب و هم مبلغ نیازمند بازپرداخت ثبت شده است. جزئیات مالی را بررسی کنید."
      : "اطلاعات مالی این نوبت کامل نیست. پیش از ثبت دریافت، صورتحساب و تراکنش‌ها را بررسی کنید.");
  return (
    <>
      <button type="button" className="ds-finance-review-trigger" data-testid="finance-review-warn"
        aria-label="نیازمند بررسی مالی" ref={refs.setReference} {...getReferenceProps({
          onFocus: () => setOpen(true),
          onBlur: () => setOpen(false),
        })}>
        <Icon name="alert" size="sm" />
      </button>
      {open ? <FloatingPortal>
        {/* Floating UI provides a callback ref, as in the shared Popover. */}
        <div
          // eslint-disable-next-line react-hooks/refs -- Floating UI callback ref
          ref={refs.setFloating} style={floatingStyles} className="ds-finance-review-tooltip"
          data-testid="finance-review-tooltip" {...getFloatingProps()}>{reason}</div>
      </FloatingPortal> : null}
    </>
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
