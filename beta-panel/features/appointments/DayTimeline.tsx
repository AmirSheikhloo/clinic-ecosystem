"use client";

import { useEffect, useRef } from "react";
import { AppointmentNoteMarker } from "./AppointmentNoteMarker";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { formatTehranTime } from "@/lib/format/jalali";
import { tehranTodayYmd } from "@/lib/client";
import { appointmentStatusLabel, appointmentStatusTone } from "@/lib/format/status";
import { layoutDay, minutesOfDay } from "./day-layout";
import type { AppointmentItem } from "./types";

type Props = {
  items: AppointmentItem[];
  /** Tehran YMD for the visible day; enables the current-time indicator when it is today. */
  dateYmd?: string;
  onOpen?: ((item: AppointmentItem) => void) | null;
};

const DEFAULT_FIRST_HOUR = 8;
const DEFAULT_LAST_HOUR = 20;

/**
 * Proportional day schedule. The hour range widens when an appointment falls outside working hours,
 * overlapping visits share the row side by side, and a dense day scrolls inside its own frame.
 */
export function DayTimeline({ items, dateYmd, onOpen }: Props) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const placements = layoutDay(items);
  const firstId = items.map((item) => item.appointment_id).sort().join(",");

  // Bring the earliest visit into view; the frame itself scrolls when the day is long.
  useEffect(() => {
    const frame = scroller.current;
    if (!frame) return;
    const tops = Array.from(frame.querySelectorAll<HTMLElement>(".ds-day-event")).map((node) => node.offsetTop);
    if (tops.length) frame.scrollTop = Math.max(0, Math.min(...tops) - 16);
  }, [firstId]);
  const startHours = items.map((item) => Math.floor(minutesOfDay(item.scheduled_start_at_utc) / 60));
  const endHours = Array.from(placements.values()).map((place) => Math.ceil(place.endMinutes / 60) - 1);
  const first = items.length ? Math.min(DEFAULT_FIRST_HOUR, ...startHours) : DEFAULT_FIRST_HOUR;
  const last = items.length ? Math.min(23, Math.max(DEFAULT_LAST_HOUR, ...startHours, ...endHours)) : DEFAULT_LAST_HOUR;
  const hours = Array.from({ length: last - first + 1 }, (_, index) => first + index);
  const isToday = (dateYmd ?? tehranTodayYmd()) === tehranTodayYmd();
  const nowMinutes = minutesOfDay(new Date().toISOString());
  const showNow = isToday && nowMinutes >= first * 60 && nowMinutes <= (last + 1) * 60;

  return (
    <section className="ds-card p-4" data-testid="appointments-timeline" aria-label="جدول زمانی روزانه">
      <h2 className="ds-section-title mb-3">جدول زمانی روز</h2>
      <div ref={scroller} className="ds-day-scroll" tabIndex={0} aria-label="جدول زمانی؛ برای پیمایش از کلیدهای جهت‌نما استفاده کنید">
        <div className="ds-day-grid" style={{ "--ds-hours": hours.length } as React.CSSProperties}>
          <ol className="ds-day-hours" aria-hidden="true">
            {hours.map((hour) => (
              <li key={hour}>{String(hour).padStart(2, "0")}:00</li>
            ))}
          </ol>
          <div className="ds-day-track">
            {hours.map((hour) => (
              <div key={hour} className="ds-day-line" />
            ))}
            {showNow ? (
              <div
                className="ds-day-now"
                data-testid="timeline-now"
                aria-hidden="true"
                style={{
                  insetBlockStart: `calc(var(--ds-hour-height) * ${(nowMinutes - first * 60) / 60})`,
                }}
              />
            ) : null}
            {items.map((item) => {
              const place = placements.get(item.appointment_id)!;
              const top = ((place.startMinutes - first * 60) / 60) * 100;
              const height = ((place.endMinutes - place.startMinutes) / 60) * 100;
              const compact = place.endMinutes - place.startMinutes < 45;
              const label = `${item.patient_first_name} ${item.patient_last_name}`;
              const overlapHint =
                place.lanes > 1 ? `، هم‌پوشانی مسیر ${place.lane + 1} از ${place.lanes}` : "";
              return (
                <button
                  key={item.appointment_id}
                  type="button"
                  disabled={!onOpen}
                  onClick={() => onOpen?.(item)}
                  className="ds-day-event"
                  data-tone={appointmentStatusTone(item.status)}
                  data-testid="timeline-event"
                  data-calendar-appointment={item.appointment_id}
                  data-lanes={place.lanes}
                  aria-label={`${formatTehranTime(item.scheduled_start_at_utc)} ${label}، ${item.service_name}، ${appointmentStatusLabel(item.status)}${overlapHint}${item.has_operational_notes ? "، یادداشت نوبت دارد" : ""}`}
                  title={`${label} — ${item.service_name}${overlapHint}`}
                  style={{
                    insetBlockStart: `calc(var(--ds-hour-height) * ${top / 100})`,
                    height: `calc(var(--ds-hour-height) * ${height / 100} - 2px)`,
                    insetInlineStart: `${(place.lane / place.lanes) * 100}%`,
                    width: `calc(${100 / place.lanes}% - 4px)`,
                  }}
                >
                  <span className="flex min-w-0 gap-1.5">
                    <span className="flex-none tabular-nums font-medium">{formatTehranTime(item.scheduled_start_at_utc)}</span>
                    <span className="truncate">{label}</span>
                    {item.has_operational_notes ? <AppointmentNoteMarker /> : null}
                  </span>
                  {compact ? null : (
                    <>
                      <span className="ds-day-event-service truncate">{item.service_name}</span>
                      <StatusBadge tone={appointmentStatusTone(item.status)}>{appointmentStatusLabel(item.status)}</StatusBadge>
                    </>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
