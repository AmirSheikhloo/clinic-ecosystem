"use client";

import { useId, useRef, useState, type ChangeEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { normalizeInputDigits } from "@/lib/format/digits";
import { formatJalaliInput, parseJalaliInput } from "@/lib/calendar/jalali-input";
import { selectDeskSegment, editDeskSegment, clampDeskText, resetDeskSegments } from "./desk-segment-edit";
import { JalaliCalendarPicker } from "./JalaliCalendarPicker";

export type JalaliDateFieldProps = {
  label?: string;
  caption?: string;
  /** Gregorian `YYYY-MM-DD` (Asia/Tehran) or empty. */
  value: string;
  onChange: (ymd: string) => void;
  min?: string;
  max?: string;
  required?: boolean;
  disabled?: boolean;
  hint?: string;
  error?: string;
  testId: string;
  /** Accessible name when no visible label is rendered. */
  ariaLabel?: string;
  allowClear?: boolean;
  className?: string;
  compact?: boolean;
  enhancedCalendar?: boolean;
  onValidityChange?: (valid: boolean) => void;
};

function autoSlash(text: string): string {
  return /^\d{8}$/.test(text) ? `${text.slice(0, 4)}/${text.slice(4, 6)}/${text.slice(6)}` : text;
}

/**
 * The single date control for the application: Jalali text entry (Latin digits) plus a calendar popover.
 * The API contract stays Gregorian; conversion happens only here.
 */
export function JalaliDateField({
  label,
  caption,
  value,
  onChange,
  min,
  max,
  required,
  disabled,
  hint,
  error,
  testId,
  ariaLabel,
  allowClear = false,
  className = "",
  compact = false,
  enhancedCalendar = false,
  onValidityChange,
}: JalaliDateFieldProps) {
  const inputId = useId();
  const noteId = `${inputId}-note`;
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [partialSegment,setPartialSegment]=useState(false);

  const allowed = (ymd: string) => (!min || ymd >= min) && (!max || ymd <= max);
  const parsedDraft = draft === null || partialSegment ? null : parseJalaliInput(draft);
  const draftOutOfRange = parsedDraft !== null && !allowed(parsedDraft);
  let shown: string;
  if (draft === null) shown = formatJalaliInput(value);
  else if (draftOutOfRange) shown = draft;
  else if (parsedDraft !== null) shown = parsedDraft === value ? draft : formatJalaliInput(value);
  else shown = value ? formatJalaliInput(value) : draft;
  const rangeError = draftOutOfRange || (value && !allowed(value)) ? "تاریخ خارج از بازهٔ مجاز است" : undefined;
  const typedInvalid = draft !== null && draft.trim() !== "" && parsedDraft === null && !value;
  const message = error ?? rangeError ?? (typedInvalid ? "تاریخ معتبر نیست" : undefined);

  function commit(next: string) {
    resetDeskSegments(inputRef.current);setPartialSegment(false);
    onChange(next);
    onValidityChange?.(true);
    setDraft(null);
    setOpen(false);
    inputRef.current?.focus();
  }

  function onInput(event: ChangeEvent<HTMLInputElement>) {
    resetDeskSegments(inputRef.current);setPartialSegment(false);
    const raw = autoSlash(normalizeInputDigits(event.target.value));
    const text = compact ? clampDeskText(raw,"date") : raw;
    setDraft(text);
    const parsed = parseJalaliInput(text);
    onChange(parsed && allowed(parsed) ? parsed : "");
    onValidityChange?.(!text.trim() || !!(parsed && allowed(parsed)));
  }

  return (
    <div className={`space-y-1 text-sm ${className}`.trim()}>
      {label ? (
        <label className="ds-field-label" htmlFor={inputId}>
          {label}
        </label>
      ) : null}
      <div ref={wrapRef} className={compact ? "desk-inline-picker" : "relative flex items-center gap-1.5"}>
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          dir="ltr"
          inputMode="numeric"
          autoComplete="off"
          className={`ds-input text-right${partialSegment?" desk-partial-segment":""}`}
          placeholder="1405/09/04"
          maxLength={10}
          value={shown}
          required={required}
          disabled={disabled}
          aria-label={label ? undefined : ariaLabel}
          aria-describedby={message || hint ? noteId : undefined}
          aria-invalid={message ? true : undefined}
          aria-haspopup="dialog"
          data-testid={testId}
          onChange={onInput}
          onClick={e=>{if(compact) selectDeskSegment(e.currentTarget,"date");}}
          onBlur={() => {
            if (draft !== null && parsedDraft !== null && !draftOutOfRange) setDraft(null);
          }}
          onKeyDown={(event) => {
            if (compact && editDeskSegment(event,"date",(next,complete)=>{setPartialSegment(!complete);setDraft(next);const parsed=complete?parseJalaliInput(next):null;onChange(parsed && allowed(parsed) ? parsed : "");onValidityChange?.(!next.trim() || !!(parsed && allowed(parsed)));})) return;
            if (event.key === "ArrowDown" && !disabled) {
              event.preventDefault();
              setOpen(true);
            }
          }}
        />
        {caption && !message && <span className="visit-date-label" data-testid={testId+"-date-label"}>{caption}</span>}
        <Button
          variant="ghost"
          icon="calendar"
          disabled={disabled}
          aria-label={label ? `انتخاب ${label} از تقویم` : "انتخاب از تقویم"}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          data-testid={`${testId}-open`}
        />
        <Popover
          open={open}
          onClose={() => setOpen(false)}
          anchorRef={wrapRef}
          returnFocusRef={inputRef}
          label="انتخاب تاریخ شمسی"
          role="dialog"
          testId={`${testId}-popover`}
          className={enhancedCalendar ? "desk-calendar-popover desk-birth-calendar" : compact ? "desk-calendar-popover" : undefined}
          maxPanelHeight={enhancedCalendar ? 440 : undefined}
        >
          <JalaliCalendarPicker
            compact={compact}
            enhanced={enhancedCalendar}
            value={value}
            min={min}
            max={max}
            testId={testId}
            onSelect={commit}
            onClear={allowClear ? () => commit("") : undefined}
          />
        </Popover>
      </div>
      {message ? (
        <p id={noteId} className="ds-field-error" role="alert">
          {message}
        </p>
      ) : hint ? (
        <p id={noteId} className="ds-hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
