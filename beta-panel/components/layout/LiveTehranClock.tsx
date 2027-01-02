"use client";

import { useNow } from "@/lib/use-now";
import { toLatinDigits } from "@/lib/format/digits";
import { formatTehranClock } from "@/lib/tehran";

const TEHRAN_TZ = "Asia/Tehran";

/** Stable LTR Jalali date parts — avoids bidi orphaning of the day digit in the top bar. */
export function jalaliDateParts(now: Date): { day: string; month: string; year: string } {
  const parts = new Intl.DateTimeFormat("fa-IR", {
    timeZone: TEHRAN_TZ,
    calendar: "persian",
    numberingSystem: "latn",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).formatToParts(now);
  const map = Object.fromEntries(parts.filter((p) => p.type !== "literal").map((p) => [p.type, p.value]));
  return {
    day: toLatinDigits(map.day || ""),
    month: map.month || "",
    year: toLatinDigits(map.year || ""),
  };
}

/** Full Persian Jalali date + Tehran 24h clock for the top bar (Latin digits). */
export function LiveTehranClock() {
  const timestamp = useNow(15_000);
  // Keep the prerender and first client render identical, including across Tehran midnight.
  if (!timestamp) return <span className="ds-tehran-clock" aria-hidden="true">&nbsp;</span>;
  const now = new Date(timestamp);
  const { day, month, year } = jalaliDateParts(now);
  const timePart = formatTehranClock(now);
  const label = `${day} ${month} ${year} · ${timePart}`;

  return (
    <time
      className="ds-tehran-clock text-xs tabular-nums text-[var(--ds-text-muted)]"
      data-testid="tehran-clock"
      dateTime={now.toISOString()}
      title={`${label} (Asia/Tehran)`}
    >
      <span className="ds-tehran-clock-inner" dir="rtl">
        <span className="ds-tehran-clock-date" data-testid="tehran-clock-date" dir="rtl">
          <bdi dir="ltr">{day}</bdi>
          {" "}
          <span>{month}</span>
          {" "}
          <bdi dir="ltr">{year}</bdi>
        </span>
        <span aria-hidden="true">·</span>
        <bdi dir="ltr" data-testid="tehran-clock-time">{timePart}</bdi>
      </span>
    </time>
  );
}
