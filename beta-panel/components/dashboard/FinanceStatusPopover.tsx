"use client";

import { useEffect, useId, useRef, useState } from "react";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Icon } from "@/components/ui/Icon";
import { financialStatusFa } from "@/lib/format/operational-status";
import { apiJson } from "@/lib/api";

export type FinanceQuickMethod = "UNPAID" | "CASH" | "POS" | "CARD_TO_CARD" | "REFUND" | "MORE";

type Props = {
  appointmentId: string;
  patientId: string;
  code?: string | null;
  label?: string | null;
  outstandingIrr?: number | null;
  paymentMethodLabel?: string | null;
  financeReviewRequired?: boolean;
  canEdit?: boolean;
  onChanged?: () => void;
  onOpenDetail?: () => void;
};

const QUICK: { value: FinanceQuickMethod; label: string }[] = [
  { value: "UNPAID", label: "پرداخت‌نشده" },
  { value: "CASH", label: "نقدی" },
  { value: "POS", label: "دستگاه پوز" },
  { value: "CARD_TO_CARD", label: "کارت‌به‌کارت" },
  { value: "REFUND", label: "عودت وجه" },
  { value: "MORE", label: "بیشتر…" },
];

const REFUND_REASONS = [
  { value: "CANCELLED_SERVICE", label: "لغو خدمت" },
  { value: "PATIENT_REQUEST", label: "درخواست بیمار" },
  { value: "DUPLICATE_PAYMENT", label: "پرداخت تکراری" },
  { value: "OTHER", label: "سایر" },
];

const METHOD_FA: Record<string, string> = {
  CASH: "نقدی",
  POS: "دستگاه پوز",
  CARD_TO_CARD: "کارت‌به‌کارت",
  UNPAID: "پرداخت‌نشده",
  REFUND: "عودت وجه",
};

/** Persian-first receptionist finance control — popover, not English drawer. */
export function FinanceStatusPopover({
  appointmentId,
  patientId,
  code,
  label,
  outstandingIrr,
  paymentMethodLabel,
  financeReviewRequired,
  canEdit,
  onChanged,
  onOpenDetail,
}: Props) {
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refundReason, setRefundReason] = useState("CANCELLED_SERVICE");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const text = label && !/^[A-Z_]+$/.test(label) ? label : financialStatusFa(code ?? label);

  useEffect(() => {
    if (!open) return;
    function onDoc(ev: MouseEvent) {
      if (!rootRef.current?.contains(ev.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  async function apply(method: FinanceQuickMethod) {
    if (method === "MORE") {
      setOpen(false);
      onOpenDetail?.();
      return;
    }
    if (method === "CARD_TO_CARD") {
      setError("کارت‌به‌کارت زنده در این محیط غیرفعال است — فقط نمایش آزمایشی.");
      return;
    }
    setBusy(true);
    setError(null);
    const result = await apiJson(`/api/v1/dashboard/appointments/${appointmentId}/finance-quick`, {
      method: "POST",
      body: {
        patient_id: patientId,
        action: method,
        reason_code: method === "REFUND" ? refundReason : undefined,
        note: note.trim() || undefined,
      },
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
      <span className="ds-finance-status-label">{text}</span>
      {methodLine ? <span className="ds-finance-method">{methodLine}</span> : null}
      {typeof outstandingIrr === "number" && outstandingIrr > 0 ? (
        <span className="ltr-isolate ds-finance-outstanding" dir="ltr">
          مانده {outstandingIrr.toLocaleString("en-US")} ریال
        </span>
      ) : null}
      {financeReviewRequired ? (
        <span className="ds-finance-review-warn" data-testid="finance-review-warn">
          نیازمند بررسی مالی
        </span>
      ) : null}
    </span>
  );

  if (!canEdit) return body;

  return (
    <div className="ds-finance-popover" ref={rootRef} data-testid="finance-status-popover">
      <button
        type="button"
        className="ds-finance-cell-btn"
        aria-expanded={open}
        aria-controls={panelId}
        data-testid="dashboard-open-finance"
        onClick={() => setOpen((v) => !v)}
      >
        {body}
      </button>
      {open ? (
        <div id={panelId} className="ds-finance-popover-panel" role="dialog" aria-label="وضعیت مالی">
          <p className="mb-2 text-xs font-medium text-[var(--ds-heading)]">ثبت وضعیت مالی</p>
          <div className="grid gap-1.5">
            {QUICK.map((item) => (
              <button
                key={item.value}
                type="button"
                className="ds-finance-quick-option"
                disabled={busy}
                data-testid={`finance-quick-${item.value}`}
                onClick={() => void apply(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="mt-2 space-y-2 border-t border-[var(--ds-border)] pt-2">
            <SelectMenu
              label="دلیل عودت"
              value={refundReason}
              options={REFUND_REASONS}
              onChange={setRefundReason}
              testId="finance-refund-reason"
            />
            <label className="block text-xs">
              توضیح (اختیاری)
              <textarea
                className="ds-input mt-1 min-h-[3rem] text-sm"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                data-testid="finance-note"
              />
            </label>
          </div>
          {error ? (
            <p className="mt-2 text-xs text-[var(--ds-danger)]" role="alert">
              {error}
            </p>
          ) : null}
          <button type="button" className="ds-btn ds-btn-ghost ds-btn-sm mt-2" onClick={() => setOpen(false)}>
            <Icon name="close" size="sm" /> بستن
          </button>
        </div>
      ) : null}
    </div>
  );
}
