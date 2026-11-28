"use client";

import { useRef, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { Popover } from "@/components/ui/Popover";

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
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const anchor = useRef<HTMLButtonElement>(null);
  const error = timeRangeError(draft, enforceOrder);
  const summary = [value.from && `از ${value.from}`, value.to && `تا ${value.to}`].filter(Boolean).join(" ");
  function apply(range: TimeRangeValue) {
    onChange(range);
    setOpen(false);
  }
  return (
    <fieldset className={`min-w-0 text-sm ${className}`} disabled={disabled} data-testid={testId}>
      <legend className="ds-field-label mb-1">{label}</legend>
      <button type="button" ref={anchor} className="ds-input flex items-center justify-between gap-2"
        aria-label={`${label}، ${summary || "همه ساعت‌ها"}`} aria-haspopup="dialog" aria-expanded={open}
        onClick={() => { setDraft(value); setOpen(!open); }}>
        <span>{summary || "همه ساعت‌ها"}</span><Icon name="clock" size="sm" />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={anchor} returnFocusRef={anchor} role="dialog" label={label}>
        <div className="w-64 max-w-full space-y-3 p-3">
          <div className="grid grid-cols-2 gap-2">
            {(["from", "to"] as const).map((end) => (
              <label key={end} className="min-w-0 text-sm">
                {end === "from" ? "از ساعت" : "تا ساعت"}
                <input type="time" dir="ltr" className="ds-input mt-1" value={draft[end]} required={!openEnded}
                  data-testid={`${testId}-${end}`} onChange={(event) => setDraft({ ...draft, [end]: event.target.value })} />
              </label>
            ))}
          </div>
          {error ? <p role="alert" className="ds-field-error">{error}</p> : null}
          <div className="flex items-center gap-2">
            <button type="button" className="ds-btn ds-btn-primary ds-btn-sm" disabled={!!error || (!openEnded && (!draft.from || !draft.to))}
              onClick={() => apply(draft)}>اعمال بازه</button>
            {openEnded ? <button type="button" className="ds-btn ds-btn-subtle ds-btn-sm" onClick={() => apply({ from: "", to: "" })}>همه ساعت‌ها</button> : null}
          </div>
        </div>
      </Popover>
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
