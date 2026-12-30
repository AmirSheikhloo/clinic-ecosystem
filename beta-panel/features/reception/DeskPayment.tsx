"use client";
import { useState } from "react";
import { MoneyInput } from "@/components/forms/MoneyInput";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/forms/SegmentedControl";
import { useApiQuery } from "@/lib/use-api-query";
import { formatToman } from "@/lib/format/money";
import type { DeskDiscount } from "./ReviewDiscounts";
import { methods, splitDue, type Tender, type Method } from "./desk-amounts";
import type { DraftServiceLine } from "./types";

export type Payment = {
  method: Method | "NONE" | "SPLIT";
  amounts: Tender;
  creditId: string;
  credit: number;
  advance: number;
};
export const empty: Payment = { method: "CASH", amounts: {}, creditId: "", credit: 0, advance: 0 };
type Props = {
  value: Payment;
  onChange: (v: Payment) => void;
  due: number;
  patient: string;
  canPay: boolean;
  canCredit: boolean;
  line?: DraftServiceLine;
};
export function calculatePayment(value: Payment, due: number) {
  const credit = Math.min(value.credit, due);
  const rest = due - credit;
  const advance =
    rest > 0 && !credit && (value.method === "CASH" || value.method === "POS") ? value.advance : 0;
  const amounts: Tender =
    value.method === "NONE"
      ? {}
      : value.method === "SPLIT"
        ? value.amounts
        : { [value.method]: advance ? rest + advance : Math.min(rest, value.amounts[value.method] ?? rest) };
  const payments = Object.entries(amounts)
    .filter(([, n]) => n > 0)
    .map(([method, amount_irr]) => ({ method, amount_irr }));
  const received = payments.reduce((n, p) => n + p.amount_irr, 0);
  return { credit, rest, advance, amounts, payments, received, remaining: rest + advance - received };
}
export function DeskPayment({ value, onChange, due, patient, canPay, canCredit, line }: Props) {
  const creditQuery = useApiQuery<{ items: { id: string; receipt_number: string; available_irr: string }[] }>(
    canCredit ? `/api/v1/finance/desk-credit/${patient}` : null,
    "اعتبار بیمار در دسترس نیست",
  );
  const credits = creditQuery.data?.items ?? [];
  const source = credits.find((i) => i.id === value.creditId);
  const { rest, advance, amounts, remaining } = calculatePayment(value, due);
  const prepay = line?.advance;
  const single = value.method !== "SPLIT" && value.method !== "NONE";
  const [count, setCount] = useState(1);
  if (!canPay) return <p className="ds-hint">فقط امکان ثبت بدون دریافت وجه وجود دارد.</p>;
  return (
    <div className="space-y-3">
      {credits.length > 0 && due > 0 && (
        <div className="grid grid-cols-2 gap-2">
          <label>
            اعتبار موجود
            <select
              className="ds-input"
              value={value.creditId}
              onChange={(e) =>
                onChange({ ...value, amounts: {}, advance: 0, creditId: e.target.value, credit: 0 })
              }
            >
              <option value="">بدون مصرف اعتبار</option>
              {credits.map((c) => (
                <option key={c.id} value={c.id}>
                  {formatToman(c.available_irr)} · {c.receipt_number.slice(-6)}
                </option>
              ))}
            </select>
          </label>
          {source && (
            <label>
              مصرف اعتبار (تومان)
              <MoneyInput
                maxIrr={Math.min(due, Number(source.available_irr))}
                valueIrr={value.credit || ""}
                onValueIrrChange={(v) => onChange({ ...value, credit: v || 0, amounts: {} })}
              />
            </label>
          )}
        </div>
      )}
      {creditQuery.error && <p className="ds-hint">{creditQuery.error.message}</p>}
      <div role="group" aria-label="روش پرداخت" className="flex flex-wrap gap-1">
        {([...Object.keys(methods), "SPLIT", "NONE"] as Payment["method"][]).map((m) => (
          <Button
            key={m}
            size="sm"
            variant={value.method === m ? "primary" : "subtle"}
            aria-pressed={value.method === m}
            data-testid={`cashier-pay-${m.toLowerCase()}`}
            onClick={() => onChange({ ...value, method: m, amounts: {}, advance: 0 })}
          >
            {m === "SPLIT" ? "ترکیبی" : m === "NONE" ? "بدون دریافت" : methods[m]}
          </Button>
        ))}
      </div>
      {rest > 0 && value.method !== "NONE" && (
        <div className="grid gap-2 sm:grid-cols-3">
          {(Object.keys(methods) as Method[])
            .filter((m) => !single || m === value.method)
            .map((m) => (
              <label key={m} className={single ? "sm:col-span-3" : ""}>
                {methods[m]} (تومان)
                <MoneyInput
                  valueIrr={advance ? rest + advance : (value.amounts[m] ?? "")}
                  maxIrr={single ? rest : splitDue(value.amounts, rest, m)}
                  disabled={!!advance}
                  placeholder={formatToman(single ? rest : splitDue(value.amounts, rest, m))}
                  data-testid={single ? "cashier-pay-amount" : "pay-" + m}
                  onValueIrrChange={(n) => onChange({ ...value, amounts: { ...value.amounts, [m]: n || 0 } })}
                />
              </label>
            ))}
        </div>
      )}
      {prepay &&
        line &&
        prepay.remaining > 0 &&
        (prepay.all || prepay.some) &&
        rest > 0 &&
        !value.credit &&
        (value.method === "CASH" || value.method === "POS") && (
          <div className="space-y-2">
            <p>پیش‌پرداخت به شکل اعتبار ریالی بیمار</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="ghost" onClick={() => onChange({ ...value, advance: 0 })}>
                فقط جلسه فعلی
              </Button>
              {prepay.some && prepay.remaining > 1 && (
                <>
                  <input
                    className="ds-input"
                    style={{ width: 78 }}
                    aria-label="تعداد جلسات آینده"
                    min={1}
                    max={prepay.remaining - 1}
                    type="number"
                    value={count}
                    onChange={(e) => {
                      setCount(+e.target.value);
                      onChange({ ...value, advance: 0 });
                    }}
                  />
                  <Button
                    size="sm"
                    variant="subtle"
                    disabled={count < 1 || count >= prepay.remaining || !Number.isInteger(count)}
                    onClick={() => onChange({ ...value, advance: count * line.priceIrr })}
                  >
                    افزودن اعتبار چند جلسه
                  </Button>
                </>
              )}
              {prepay.all && (
                <Button
                  variant="subtle"
                  size="sm"
                  onClick={() => onChange({ ...value, advance: prepay.remaining * line.priceIrr })}
                >
                  تمام جلسات باقی‌مانده
                </Button>
              )}
            </div>
            {advance > 0 && (
              <p>
                {formatToman(advance)} تومان اعتبار به بیمار اضافه می‌شود. تعرفه روز مراجعه ملاک است و این
                اعتبار به‌تنهایی نوبت ایجاد نمی‌کند.
              </p>
            )}
          </div>
        )}
      <div className="visit-total">
        <span>مانده پس از پرداخت</span>
        <b data-testid="payment-remaining">{formatToman(remaining)} تومان</b>
      </div>
    </div>
  );
}

export function OverallDiscount({
  value,
  onChange,
  limit,
}: {
  value: DeskDiscount;
  onChange: (d: DeskDiscount) => void;
  limit: number;
}) {
  const [open, setOpen] = useState(value.mode !== "none");
  return (
    <div className="space-y-2">
      <Button variant="ghost" size="sm" icon="percent" aria-expanded={open} onClick={() => setOpen(!open)}>
        تخفیف کلی
      </Button>
      {open && (
        <>
          <SegmentedControl
            label="نوع تخفیف"
            value={value.mode}
            testId="cashier-discount-mode"
            options={[
              { value: "none", label: "بدون تخفیف", testId: "cashier-discount-none" },
              { value: "fixed", label: "مبلغ ثابت", testId: "cashier-discount-fixed-mode" },
              { value: "percent", label: "درصدی", testId: "cashier-discount-percent-mode" },
            ]}
            onChange={(mode) => onChange({ mode, fixed: 0, bps: 0 })}
          />
          {value.mode === "fixed" ? (
            <label>
              تخفیف (تومان)
              <MoneyInput
                valueIrr={value.fixed || ""}
                maxIrr={limit}
                onValueIrrChange={(v) => onChange({ ...value, fixed: v || 0 })}
                data-testid="cashier-discount"
              />
            </label>
          ) : value.mode === "percent" ? (
            <label>
              درصد تخفیف
              <input
                type="number"
                className="ds-input"
                min={0}
                max={100}
                step={0.01}
                value={value.bps / 100}
                onChange={(e) =>
                  onChange({
                    ...value,
                    bps: Math.round(Math.max(0, Math.min(100, +e.target.value || 0)) * 100),
                  })
                }
                data-testid="cashier-discount-bps"
              />
            </label>
          ) : null}
        </>
      )}
    </div>
  );
}
