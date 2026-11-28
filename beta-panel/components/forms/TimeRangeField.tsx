"use client";

import { TimeField } from "@/components/forms/jalali/TimeField";

export type TimeRangeValue = {
  from: string;
  to: string;
};

type Props = {
  /** Persian group label — default: بازه ساعت مراجعه */
  label?: string;
  value: TimeRangeValue;
  onChange: (next: TimeRangeValue) => void;
  /** Allow empty start and/or end (open-ended range). */
  openEnded?: boolean;
  disabled?: boolean;
  testId?: string;
  className?: string;
  /** When both ends are set, require start <= end (single-day). */
  enforceOrder?: boolean;
};

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidHhMm(value: string): boolean {
  return value === "" || TIME_RE.test(value);
}

export function timeRangeError(value: TimeRangeValue, enforceOrder = true): string | null {
  if (!isValidHhMm(value.from) || !isValidHhMm(value.to)) {
    return "ساعت باید به صورت 24ساعته HH:mm باشد";
  }
  if (enforceOrder && value.from && value.to && value.from > value.to) {
    return "ساعت شروع نباید بعد از ساعت پایان باشد";
  }
  return null;
}

/**
 * Shared coherent time-range control: one visual group, 24h HH:mm, no seconds/AM-PM.
 * Incomplete ends are kept empty; only valid complete values should be applied to filters.
 */
export function TimeRangeField({
  label = "بازه ساعت مراجعه",
  value,
  onChange,
  openEnded = true,
  disabled,
  testId = "time-range",
  className = "",
  enforceOrder = true,
}: Props) {
  const error = timeRangeError(value, enforceOrder);
  const fromRequired = !openEnded;
  const toRequired = !openEnded;

  return (
    <fieldset
      className={`ds-time-range ${className}`.trim()}
      data-testid={testId}
      disabled={disabled}
      aria-invalid={error ? true : undefined}
    >
      <legend className="ds-field-label mb-1 text-sm">{label}</legend>
      <div className="ds-time-range-group">
        <TimeField
          label="از"
          ariaLabel={`${label} — از`}
          value={value.from}
          onChange={(from) => onChange({ ...value, from })}
          disabled={disabled}
          required={fromRequired}
          testId={`${testId}-from`}
        />
        <span className="ds-time-range-sep" aria-hidden>
          تا
        </span>
        <TimeField
          label="تا"
          ariaLabel={`${label} — تا`}
          value={value.to}
          onChange={(to) => onChange({ ...value, to })}
          disabled={disabled}
          required={toRequired}
          testId={`${testId}-to`}
        />
      </div>
      {error ? (
        <p className="mt-1 text-xs text-[var(--ds-danger)]" role="alert" data-testid={`${testId}-error`}>
          {error}
        </p>
      ) : (
        <p className="mt-1 text-xs text-[var(--ds-text-muted)]">قالب 24ساعته HH:mm — بدون ثانیه</p>
      )}
    </fieldset>
  );
}

/** Return only backend-safe filter values (drop incomplete/invalid). */
export function sanitizeTimeRangeForFilter(value: TimeRangeValue, enforceOrder = true): TimeRangeValue {
  const from = isValidHhMm(value.from) && value.from ? value.from : "";
  const to = isValidHhMm(value.to) && value.to ? value.to : "";
  if (enforceOrder && from && to && from > to) {
    return { from: "", to: "" };
  }
  return { from, to };
}
