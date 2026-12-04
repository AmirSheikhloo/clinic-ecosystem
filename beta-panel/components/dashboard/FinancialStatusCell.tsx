"use client";

import { useState } from "react";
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
};

export function FinanceStatusContent({
  code, label, outstandingIrr, paymentMethodLabel, menu,
}: StatusProps & { menu?: boolean }) {
  const text = code ? financialStatusFa(code) : financialStatusFa(label);
  const balance = ![null, undefined, "UNKNOWN", "NONE", "REFUND_PENDING"].includes(code)
    && typeof outstandingIrr === "number" && outstandingIrr > 0;
  const method = code === "PAID" && !balance && paymentMethodLabel;
  return (
    <span className="ds-finance-cell" data-testid="finance-status-cell">
      <span data-finance-tone={financeTone(code)} className="ds-finance-status-label inline-flex items-center gap-1 rounded-full px-2 py-1">
        <Icon name={financeStatusIcon(code)} size="sm" />{text}
        {menu ? <Icon name="chevronDown" size="sm" /> : null}
      </span>
      {balance ? (
        <span className="ds-finance-outstanding" data-testid="finance-cell-outstanding">
          مانده <bdi dir="ltr">{formatToman(outstandingIrr)}</bdi> تومان
        </span>
      ) : method ? <span className="ds-finance-method">{method}</span> : null}
    </span>
  );
}

export function FinanceReviewWarning({ code }: Pick<StatusProps, "code">) {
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
  const reason = code === "UNPAID"
    ? "خدمت انجام شده و دریافت بابت این صورتحساب ثبت نشده است."
    : code === "REFUND_PENDING"
      ? "برای این نوبت هم ماندهٔ صورتحساب و هم مبلغ نیازمند بازپرداخت ثبت شده است. جزئیات مالی را بررسی کنید."
      : "اطلاعات مالی این نوبت کامل نیست. پیش از ثبت دریافت، صورتحساب و تراکنش‌ها را بررسی کنید.";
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
  financeReviewRequired, onOpen, canOpen, ...status
}: StatusProps & { financeReviewRequired?: boolean; onOpen?: () => void; canOpen?: boolean }) {
  const body = <FinanceStatusContent {...status} />;
  return (
    <span className="ds-finance-status-controls">
      {canOpen && onOpen ? (
        <button type="button" className="ds-finance-cell-btn is-editable" data-testid="dashboard-open-finance" onClick={onOpen}>
          {body}
        </button>
      ) : body}
      {financeReviewRequired ? <FinanceReviewWarning code={status.code} /> : null}
    </span>
  );
}
