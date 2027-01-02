"use client";

import { useId, useState } from "react";
import { tehranLocalToUtcIso } from "@/lib/tehran";
import { joinLocalDateTime, splitLocalDateTime } from "@/lib/calendar/jalali-input";
import { JalaliDateField } from "./JalaliDateField";
import { TimeField } from "./TimeField";

type Props = {
  label: string;
  /** `YYYY-MM-DDTHH:mm` Asia/Tehran wall clock, or empty until both parts are valid. */
  value: string;
  onChange: (local: string) => void;
  min?: string;
  max?: string;
  hint?: string;
  disabled?: boolean;
  required?: boolean;
  testId: string;
  compact?: boolean;
  hidePreview?: boolean;
  dateCaption?: string;
  renderTime?: (time:string, update:(next:string)=>void)=>React.ReactNode;
};

/**
 * Appointment-style date and time. The emitted value keeps the former `datetime-local` shape so
 * existing Tehran-to-UTC conversion is unchanged; it is empty while either half is missing/invalid.
 */
export function JalaliDateTimeField({ label, value, onChange, min, max, hint, disabled, required, testId, compact = false, hidePreview = false,dateCaption,renderTime }: Props) {
  const groupId = useId();
  const [partial, setPartial] = useState({ date: "", time: "" });
  const current = splitLocalDateTime(value);
  const date = value ? current.date : partial.date;
  const time = value ? current.time : partial.time;

  function update(nextDate: string, nextTime: string) {
    const joined = joinLocalDateTime(nextDate, nextTime);
    setPartial(joined ? { date: "", time: "" } : { date: nextDate, time: nextTime });
    onChange(joined);
  }

  return (
    <div role="group" aria-labelledby={groupId} className={compact ? "desk-date-time" : "space-y-1"}>
      <span id={groupId} className={compact ? "sr-only" : "ds-field-label"}>
        {label}
      </span>
      <div className={compact ? "desk-date-time-inputs" : "grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-2"}>
        <JalaliDateField
          label={compact ? (dateCaption !== undefined ? "تاریخ مراجعه" : "تاریخ") : undefined}
          caption={dateCaption}
          compact={compact}
          ariaLabel={`تاریخ ${label}`}
          value={date}
          min={min}
          max={max}
          disabled={disabled}
          required={required}
          testId={testId}
          onChange={(next) => update(next, time)}
        />
        {renderTime ? renderTime(time,next=>update(date,next)) : <TimeField
          label={compact ? "ساعت" : undefined}
          compact={compact}
          ariaLabel={`ساعت ${label}`}
          value={time}
          disabled={disabled}
          required={required}
          testId={`${testId}-time`}
          onChange={(next) => update(date, next)}
        />}
      </div>
      {compact && date && !hidePreview ? <p className="desk-date-preview" data-testid={`${testId}-date-label`}>{new Intl.DateTimeFormat("fa-IR",{calendar:"persian",numberingSystem:"latn",timeZone:"Asia/Tehran",weekday:"long",year:"numeric",month:"long",day:"numeric"}).format(new Date(tehranLocalToUtcIso(date+"T12:00")))}{time ? ` — ساعت ${time}` : ""}</p> : hint ? <p className="ds-hint">{hint}</p> : null}
    </div>
  );
}
