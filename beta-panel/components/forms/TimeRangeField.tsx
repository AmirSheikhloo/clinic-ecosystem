"use client";

import { useRef, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { Popover } from "@/components/ui/Popover";
import { normalizeInputDigits } from "@/lib/format/digits";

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

type TimeParts = { hour: string; minute: string };
type RangeParts = { from: TimeParts; to: TimeParts };

function splitTime(value: string): TimeParts {
  const [hour = "", minute = ""] = value.split(":");
  return { hour, minute };
}
function splitRange(value: TimeRangeValue): RangeParts {
  return { from: splitTime(value.from), to: splitTime(value.to) };
}
function joinTime(parts: TimeParts): string {
  if (!parts.hour && !parts.minute) return "";
  if (!parts.hour || !parts.minute) return `${parts.hour}:${parts.minute}`;
  return `${parts.hour.padStart(2, "0")}:${parts.minute.padStart(2, "0")}`;
}

/** Reject invalid two-digit segments, never silently reverse digits. */
export function normalizeTimeSegment(raw: string, part: keyof TimeParts): string | null {
  const digits = normalizeInputDigits(raw).replace(/[^0-9]/g, "").slice(0, 2);
  if (digits.length < 2) return digits;
  if (part === "hour" && digits === "24") return "00";
  return Number(digits) <= (part === "hour" ? 23 : 59) ? digits : null;
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidHhMm(value: string): boolean {
  return value === "" || TIME_RE.test(value);
}

export function timeRangeError(value: TimeRangeValue, enforceOrder = true): string | null {
  if (!isValidHhMm(value.from) || !isValidHhMm(value.to)) {
    return "ساعت و دقیقه را کامل و در محدوده مجاز وارد کنید";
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
  const [parts, setParts] = useState(() => splitRange(value));
  const anchor = useRef<HTMLButtonElement>(null);
  const segments = useRef<Array<HTMLInputElement | null>>([]);
  const [segmentError, setSegmentError] = useState(false);
  const draft = { from: joinTime(parts.from), to: joinTime(parts.to) };
  const error = segmentError ? "ساعت باید بین 00 تا 23 و دقیقه بین 00 تا 59 باشد" : timeRangeError(draft, enforceOrder);
  function updatePart(end: "from" | "to", part: keyof TimeParts, raw: string) {
    const digits = normalizeTimeSegment(raw, part);
    setSegmentError(digits === null);
    if (digits === null) return;
    setParts((previous) => ({ ...previous, [end]: { ...previous[end], [part]: digits } }));
    if (digits.length === 2) {
      const index = (end === "from" ? 0 : 2) + (part === "hour" ? 0 : 1);
      segments.current[index + 1]?.focus();
      segments.current[index + 1]?.select();
    }
  }
  const summary = [value.from && `از ${value.from}`, value.to && `تا ${value.to}`].filter(Boolean).join(" ");
  function apply(range: TimeRangeValue) {
    onChange(range);
    setOpen(false);
  }
  return (
    <fieldset className={`min-w-0 text-sm ${className}`} disabled={disabled} data-testid={testId}>
      <legend className="ds-field-label mb-1">{label.endsWith(":") ? label : `${label}:`}</legend>
      <button type="button" ref={anchor} className="ds-input flex items-center justify-between gap-2"
        aria-label={`${label}، ${summary || "همه ساعت‌ها"}`} aria-haspopup="dialog" aria-expanded={open}
        onClick={() => { setParts(splitRange(value)); setSegmentError(false); setOpen(!open); }}>
        <span>{summary || "همه ساعت‌ها"}</span><Icon name="clock" size="sm" />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={anchor} returnFocusRef={anchor} role="dialog" label={label}>
        <div className="w-72 max-w-full space-y-3 p-3">
          <div className="ds-time-range-parts">
            {(["from", "to"] as const).map((end) => (
              <div key={end} className="min-w-0 text-sm" role="group" aria-label={end === "from" ? "از ساعت" : "تا ساعت"}>
                <span className="ds-field-label">{end === "from" ? "از ساعت" : "تا ساعت"}</span>
                <div dir="ltr" className="ds-time-segments">
                  {(["hour", "minute"] as const).map((part) => (
                    <span key={part} className="contents">
                      {part === "minute" ? <span aria-hidden="true">:</span> : null}
                      <input type="text" inputMode="numeric" autoComplete="off" maxLength={2}
                        className="ds-time-segment" placeholder="00"
                        ref={node => {segments.current[(end === "from" ? 0 : 2) + (part === "hour" ? 0 : 1)] = node;}}
                        onFocus={event => event.currentTarget.select()}
                        onClick={event => event.currentTarget.select()}
                        onPaste={event => {
                          const pasted = normalizeInputDigits(event.clipboardData.getData("text")).trim();
                          if (!/^\d{1,2}:\d{2}$/.test(pasted)) return;
                          event.preventDefault();
                          const [h,m] = pasted.split(":");
                          const hour = normalizeTimeSegment(h.padStart(2,"0"),"hour");
                          const minute = normalizeTimeSegment(m,"minute");
                          setSegmentError(hour === null || minute === null);
                          if (hour !== null && minute !== null) {
                            setParts(previous => ({...previous,[end]:{hour,minute}}));
                            if (end === "from") segments.current[2]?.focus();
                          }
                        }}
                        aria-label={`${end === "from" ? "شروع" : "پایان"} — ${part === "hour" ? "ساعت" : "دقیقه"}`}
                        aria-invalid={!!error}
                        data-testid={`${testId}-${end}-${part}`}
                        value={parts[end][part]} onChange={(event) => updatePart(end, part, event.target.value)} />
                    </span>
                  ))}
                </div>
              </div>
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
