"use client";

import { useId, useState, type InputHTMLAttributes, type Ref } from "react";
import { normalizeDeskPhoneInput, isValidDeskPhone } from "@/lib/phone";
import { Icon } from "@/components/ui/Icon";
import { toLatinDigits } from "@/lib/format/digits";
import { isValidNationalIdChecksum, normalizeNationalIdInput } from "@/lib/national-id";

export type DigitCounterKind = "national_id" | "phone" | "fida" | "passport";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> & {
  kind: DigitCounterKind;
  inputRef?: Ref<HTMLInputElement>;
  label?: string;
  /** Reception supports local 11-digit mobile numbers. */
  localPhone?: boolean;
  validateOnBlur?: boolean;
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
  if (kind === "fida" || kind === "passport") {
    const target = kind === "fida" ? 12 : 40;
    const valid = kind === "fida" ? /^\d{12}$/.test(value) : /^[A-Za-z0-9]{3,40}$/.test(value);
    return { remaining: Math.max(0, target - value.length), target, valid, invalid: value.length > 0 && (kind === "fida" ? !/^\d{1,12}$/.test(value) : !/^[A-Za-z0-9]{1,40}$/.test(value)) };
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
  localPhone = false,
  validateOnBlur = false,
  value,
  onValueChange,
  id,
  className = "",
  "data-testid": testId,
  ...props
}: Props) {
  const autoId = useId();
  const fieldId = id || props.name || autoId;
  const [blurredValue, setBlurredValue] = useState<string | null>(null);
  const state = localPhone && kind === "phone" ? {
    remaining: Math.max(0, 11 - value.length), target: 11,
    valid: isValidDeskPhone(value),
    invalid: value.length > 0 && (!/^0(?:9\d*)?$/.test(value) || (value.length === 11 && !isValidDeskPhone(value))),
  } : digitCounterState(kind, value);
  const invalid = validateOnBlur ? state.invalid || (value.length === state.target && !state.valid) || (blurredValue === value && (value.length > 0 || props.required) && !state.valid) : state.invalid;
  const normalize = (raw: string) => kind === "national_id" ? normalizeNationalIdInput(raw) : kind === "fida" ? toLatinDigits(raw).replace(/\D/g, "").slice(0, 12) : kind === "passport" ? toLatinDigits(raw).slice(0, 40) : localPhone ? normalizeDeskPhoneInput(raw) : normalizePhone(raw);
  const error = invalid ? (kind === "national_id" ? "کد ملی باید 10 رقم و معتبر باشد." : kind === "fida" ? "کد فیدا باید 12 رقم باشد." : kind === "passport" ? "شماره گذرنامه باید 3 تا 40 حرف انگلیسی یا رقم باشد." : localPhone ? "شماره تلفن باید 11 رقم و با 09 شروع شود." : "شماره تلفن باید 11 رقم و با صفر شروع شود.") : undefined;
  const maxLen = state.target;

  return (
    <label className="block space-y-1 text-sm" htmlFor={fieldId}>
      {label ? <span className="ds-field-label">{validateOnBlur ? label.replace(/:$/, "") : label.endsWith(":") ? label : `${label}:`}{validateOnBlur && props.required ? <span className="desk-required" aria-hidden="true"> *</span> : null}</span> : null}
      <span className={`ds-digit-counter-wrap${state.valid ? " is-valid" : ""}${invalid ? " is-invalid" : ""}`}>
        <input
          {...props}
          placeholder={props.placeholder ?? (kind === "national_id" ? "کد ملی را وارد کنید" : "شماره تلفن را وارد کنید")}
          ref={inputRef}
          id={fieldId}
          type="text"
          inputMode={kind === "passport" ? "text" : "numeric"}
          autoComplete="off"
          className={`ds-input ds-digit-counter-input ${className}`.trim()}
          value={value}
          maxLength={maxLen}
          data-testid={testId || `digit-counter-${kind}`}
          aria-invalid={invalid || undefined}
          aria-describedby={validateOnBlur && error ? `${fieldId}-error` : props["aria-describedby"]}
          onBlur={e => { setBlurredValue(e.currentTarget.value); props.onBlur?.(e); }}
          onPaste={event=>{
            props.onPaste?.(event);
            if (event.defaultPrevented || !validateOnBlur) return;
            event.preventDefault();
            const input = event.currentTarget;
            const raw = value.slice(0,input.selectionStart ?? value.length) + event.clipboardData.getData("text") + value.slice(input.selectionEnd ?? value.length);
            setBlurredValue(null);
            onValueChange(normalize(raw));
          }}
          onChange={(e) => {
            const next = normalize(e.target.value);
            setBlurredValue(null);
            onValueChange(next);
          }}
        />
        {value.length > 0 ? <span className="ds-digit-counter-badge" aria-hidden="true" data-testid={`digit-counter-badge-${kind}`}>
          {kind === "passport" && !invalid ? `${value.length}/${state.target}` : invalid ? <Icon name="close" size="sm" /> : state.valid ? <Icon name="check" size="sm" /> : state.remaining}
        </span> : null}
      </span>
      {validateOnBlur && error ? <span id={`${fieldId}-error`} className="ds-field-error block" role="alert" data-testid={testId === "patient-search-query" ? "patient-search-incomplete" : undefined}>{error}</span> : null}
    </label>
  );
}
