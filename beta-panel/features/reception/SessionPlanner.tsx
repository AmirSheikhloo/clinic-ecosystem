"use client";
import { useState } from "react";
import { JalaliDateTimeField } from "@/components/forms/jalali/JalaliDateTimeField";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { jalaliParts, jalaliMonthLength, shiftJalaliMonth } from "@/lib/calendar/jalali-grid";
import { shiftTehranYmd } from "@/lib/tehran";
import { useApiQuery } from "@/lib/use-api-query";
import type { DraftServiceLine, Availability } from "./types";
import { VisitClock } from "./VisitClock";

function proposed(line: DraftServiceLine, n: number) {
  const anchor = line.localStart.slice(0, 10);
  const delta = n * (line.interval?.value ?? 14);
  let day = shiftTehranYmd(anchor, delta);
  if (line.interval?.kind === "JALALI_CALENDAR_MONTH") {
    const start = shiftJalaliMonth(anchor, delta);
    day = shiftTehranYmd(start, Math.min(jalaliParts(anchor).jd, jalaliMonthLength(start)) - 1);
  }
  return day + line.localStart.slice(10);
}

function FutureVisit({
  line,
  value,
  change,
  index,
  provider,
}: {
  line: DraftServiceLine;
  value: string;
  change: (v: string) => void;
  index: number;
  provider?: string;
}) {
  const [day, keep] = useState(value.slice(0, 10));
  const date = value.slice(0, 10) || day;
  if (date !== day) keep(date);
  const params = new URLSearchParams({ day: date });
  if (line.departmentId) params.set("department", line.departmentId);
  if (provider) params.set("provider", provider);
  if (value) params.set("clock", value.slice(11, 16));
  const q = useApiQuery<Availability>(
    "/api/v1/desk-policy/" + line.serviceId + "?" + params,
    "ظرفیت بررسی نشد",
    0,
    { keepPrevious: true },
  );
  const capped = q.data && q.data.mode !== "FREE";
  const full = capped && !q.data?.slots.some((s) => s.time === value.slice(11, 16) && s.available > 0);
  const invalid = !value || !!q.error || q.stale || !q.data || full;
  return (
    <div className="space-y-1">
      <JalaliDateTimeField
        label={"نوبت آینده " + (index + 1)}
        testId={"future-" + index}
        value={value}
        onChange={change}
        hidePreview
        renderTime={(time, update) => (
          <VisitClock value={time} onChange={update} availability={q.data} disabled={!q.data} />
        )}
      />
      {invalid && (
        <input
          required
          tabIndex={-1}
          aria-label="زمان نامعتبر"
          className="sr-only"
          value=""
          onChange={() => {}}
        />
      )}
      {q.error ? (
        <Button size="sm" onClick={q.reload}>
          بررسی مجدد ظرفیت
        </Button>
      ) : full ? (
        <p className="ds-field-error">ساعت دیگری انتخاب کنید.</p>
      ) : q.data?.warning ? (
        <p className="ds-hint">برای این زمان حضور درمانگر تعریف نشده است.</p>
      ) : null}
    </div>
  );
}
export function SessionPlanner({
  line,
  save,
  limit,
  provider,
  disabled,
}: {
  line: DraftServiceLine;
  save: (v: DraftServiceLine) => void;
  limit: number;
  provider?: string;
  disabled: boolean;
}) {
  const [draft, edit] = useState<string[] | null>(null);
  if (!line.course || line.appointmentId || !line.advance?.remaining || !line.interval) return null;
  const max = Math.min(line.advance.remaining, limit);
  const conflict = draft?.some((v, i) => !v || v <= (i ? draft[i - 1] : line.localStart));
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        disabled={disabled}
        onClick={() => edit(line.upcoming?.map((v) => v.localStart) ?? [])}
      >
        نوبت‌های بعدی {line.upcoming?.length || ""}
      </Button>
      <Dialog open={!!draft} title="برنامه‌ریزی جلسات بعدی" onClose={() => edit(null)}>
        {draft && (
          <form
            className="space-y-3 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              if (conflict || draft.length > max || disabled) return;
              save({
                ...line,
                course: line.course?.course_id
                  ? line.course
                  : { ...line.course, new_group: line.course?.new_group ?? crypto.randomUUID() },
                upcoming: draft.map((localStart) => ({ localStart, key: crypto.randomUUID() })),
              });
              edit(null);
            }}
          >
            <p>
              نوبت‌های آینده با همین منابع و بدون دریافت هزینه در این صورتحساب ثبت می‌شوند. اگر یک نوبت معتبر
              نباشد، هیچ‌کدام از نوبت‌های گروه ثبت نمی‌شود.
            </p>
            <label>
              تعداد نوبت‌های آینده
              <select
                className="ds-input"
                value={draft.length}
                onChange={(e) =>
                  edit(Array.from({ length: +e.target.value }, (_, i) => draft[i] ?? proposed(line, i + 1)))
                }
              >
                {Array.from({ length: Math.max(0, max) + 1 }, (_, i) => (
                  <option key={i} value={i}>
                    {i || "فقط نوبت فعلی"}
                  </option>
                ))}
              </select>
            </label>
            {max < line.advance.remaining && <p className="ds-hint">در هر گروه تا 20 نوبت قابل ثبت است.</p>}
            {draft.map((v, i) => (
              <FutureVisit
                key={i}
                line={line}
                index={i}
                provider={provider}
                value={v}
                change={(x) => edit(draft.map((a, j) => (j === i ? x : a)))}
              />
            ))}
            {conflict && <p role="alert">زمان‌ها باید کامل و به ترتیب پس از نوبت فعلی باشند.</p>}
            <Button type="submit" disabled={conflict || draft.length > max || disabled}>
              افزودن به پیش‌نویس پذیرش
            </Button>
          </form>
        )}
      </Dialog>
    </>
  );
}
