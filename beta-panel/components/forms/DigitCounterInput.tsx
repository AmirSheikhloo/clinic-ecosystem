"use client";

import { useId, type InputHTMLAttributes, type Ref } from "react";
import { Icon } from "@/components/ui/Icon";
import { toLatinDigits } from "@/lib/format/digits";
import { isValidNationalIdChecksum, normalizeNationalIdInput } from "@/lib/national-id";

export type DigitCounterKind = "national_id" | "phone";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> & {
  kind: DigitCounterKind;
  inputRef?: Ref<HTMLInputElement>;
  label?: string;
  value: string;
  onValueChange: (value: string) => void;
  "data-testid"?: string;
};

function normalizePhone(raw: string): string {
  return toLatinDigits(raw).replace(/\D/g, "").slice(0, 11);
}

export function digitCounterState(kind: DigitCounterKind, value: string): {
  remaining: number;
  target: number;
  valid: boolean;
  invalid: boolean;
} {
  if (kind === "national_id") {
    const digits = normalizeNationalIdInput(value);
    const target = 10;
    const remaining = Math.max(0, target - digits.length);
    const valid = digits.length === 10 && isValidNationalIdChecksum(digits);
    const invalid = digits.length > 0 && (digits.length > 10 || (digits.length === 10 && !valid));
    return { remaining, target, valid, invalid };
  }
  const digits = normalizePhone(value);
  const target = 11;
  const remaining = Math.max(0, target - digits.length);
  const prefixOk = digits.length < 2 ? "09".startsWith(digits) : digits.startsWith("09");
  const valid = digits.length === 11 && digits.startsWith("09");
  const invalid = digits.length > 0 && (!prefixOk || (digits.length === 11 && !valid) || digits.length > 11);
  return { remaining, target, valid, invalid };
}

/** Fixed-length digit input with remaining-count badge and valid/invalid affordance. */
export function DigitCounterInput({
  kind,
  inputRef,
  label,
  value,
  onValueChange,
  id,
  className = "",
  "data-testid": testId,
  ...props
}: Props) {
  const autoId = useId();
  const fieldId = id || props.name || autoId;
  const state = digitCounterState(kind, value);
  const maxLen = kind === "national_id" ? 10 : 11;

  return (
    <label className="block space-y-1 text-sm" htmlFor={fieldId}>
      {label ? <span className="ds-field-label">{label.endsWith(":") ? label : `${label}:`}</span> : null}
      <span className={`ds-digit-counter-wrap${state.valid ? " is-valid" : ""}${state.invalid ? " is-invalid" : ""}`}>
        <input
          {...props}
          placeholder={props.placeholder ?? (kind === "national_id" ? "کد ملی را وارد کنید" : "شماره تلفن را وارد کنید")}
          ref={inputRef}
          id={fieldId}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          className={`ds-input ds-digit-counter-input ${className}`.trim()}
          value={value}
          maxLength={maxLen}
          data-testid={testId || `digit-counter-${kind}`}
          aria-invalid={state.invalid || undefined}
          onChange={(e) => {
            const next = kind === "national_id" ? normalizeNationalIdInput(e.target.value) : normalizePhone(e.target.value);
            onValueChange(next);
          }}
        />
        <span className="ds-digit-counter-badge" aria-hidden="true" data-testid={`digit-counter-badge-${kind}`}>
          {state.valid ? <Icon name="check" size="sm" /> : state.invalid ? <Icon name="close" size="sm" /> : state.remaining}
        </span>
      </span>
    </label>
  );
}
