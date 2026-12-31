"use client";
import { createPortal } from "react-dom";
import { useRef, useState } from "react";
import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { useApiQuery } from "@/lib/use-api-query";
import { formatJalaliDate, formatJalaliFromTehranYmd } from "@/lib/format/jalali";
import { tehranTodayYmd } from "@/lib/tehran";
import type { DeskCourse, Policy, Service, VisitExtras } from "./types";
import type { CourseChoice } from "@/lib/booking";

const statusLabels: Record<string, string> = {
  ACTIVE: "فعال",
  PAUSED: "متوقف",
  REASSESSMENT_REQUIRED: "نیازمند بازبینی",
  COMPLETED: "تکمیل‌شده",
  TERMINATED: "خاتمه‌یافته",
};
export function remaining(c: DeskCourse) {
  return Math.max(0, c.planned_sessions - c.completed_session_count - c.booked - c.deducted);
}
function Card({ c }: { c: DeskCourse }) {
  const [expanded, setExpanded] = useState(false);
  const details = useApiQuery<{
    items: { id: string; session_no: number; status: string; forfeited?: boolean }[];
  }>(expanded ? `/api/v1/courses/${c.id}/sessions` : null);
  const labels: Record<string, string> = {
    BOOKED: "رزروشده",
    COMPLETED: "انجام‌شده",
    VOIDED: "لغوشده",
    SUPERSEDED: "اصلاح‌شده",
    PLANNED: "برنامه‌ریزی‌شده",
  };
  return (
    <div className="min-w-0 space-y-2">
      <strong>
        دوره {c.number} · {c.planned_sessions} جلسه
      </strong>{" "}
      · {statusLabels[c.status]}
      <p className="ds-hint">
        شروع {formatJalaliDate(c.created_at_utc)}{" "}
        {c.valid_through && <> تا {formatJalaliFromTehranYmd(c.valid_through)}</>}
      </p>
      {c.planned_sessions <= 10 ? (
        <div className="flex gap-1">
          {Array.from({ length: c.planned_sessions }, (_, i) => (
            <span
              key={i}
              className="course-mark"
              data-state={
                i < c.completed_session_count
                  ? "done"
                  : i < c.completed_session_count + c.booked
                    ? "booked"
                    : "empty"
              }
            />
          ))}
        </div>
      ) : (
        <progress
          max={c.planned_sessions}
          value={c.completed_session_count}
          className="w-full"
          aria-label="پیشرفت"
        />
      )}
      <p>
        {c.completed_session_count} انجام‌شده · {c.booked} رزروشده · {remaining(c)} قابل نوبت‌دهی{" "}
        {c.deducted > 0 && <> · {c.deducted} کسرشده</>}
      </p>
      {c.next_suggested_date_tehran && (
        <p>موعد پیشنهادی {formatJalaliFromTehranYmd(c.next_suggested_date_tehran)}</p>
      )}
      <Button
        size="sm"
        variant="ghost"
        icon={expanded ? "minus" : "plus"}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        جزئیات جلسات
      </Button>
      {expanded && (
        <div>
          {details.error?.message ??
            (details.loading
              ? "در حال دریافت…"
              : !details.data?.items.length
                ? "هنوز جلسه‌ای ثبت نشده"
                : details.data.items.map((r) => (
                    <p key={r.id}>
                      جلسه {r.session_no} · {r.forfeited ? "کسر یک جلسه از دوره" : labels[r.status]}
                    </p>
                  )))}
        </div>
      )}
    </div>
  );
}

export function resolveCourse(
  policy: Policy | undefined,
  courses: DeskCourse[],
  selected: CourseChoice | null | undefined,
  day: string,
) {
  const terms = policy?.course_defaults;
  const active = courses.filter(
    (c) =>
      c.status === "ACTIVE" &&
      (!c.valid_through || c.valid_through >= (day > tehranTodayYmd() ? day : tehranTodayYmd())) &&
      remaining(c) > 0 &&
      c.can_manage,
  );
  const fallback =
    active.length === 1
      ? { course_id: active[0].id }
      : !active.length && terms?.sessions
        ? { sessions: terms.sessions, policy_version: policy?.version }
        : undefined;
  const choice = selected === undefined ? fallback : selected;
  const existing = active.find((c) => c.id === choice?.course_id);
  const count = existing?.planned_sessions ?? choice?.sessions ?? 0;
  const current = existing ? count - remaining(existing) + 1 : 1;
  const rules = existing?.terms ?? terms;
  const invalid = !!(
    (active.length > 1 && selected === undefined) ||
    (choice?.course_id && !existing) ||
    (choice && !choice.course_id && (!Number.isInteger(count) || count < 1 || count > 100))
  );
  const label = choice
    ? `جلسه ${current} از ${count} · ${existing ? "دوره " + existing.number : "دوره جدید"}`
    : invalid
      ? "انتخاب دوره"
      : "تک‌جلسه‌ای";
  const extras: VisitExtras = {
    interval:
      choice && rules?.interval_kind && rules.interval_value
        ? { kind: rules.interval_kind, value: rules.interval_value }
        : undefined,
    course: choice ?? undefined,
    courseLabel: choice ? label : undefined,
    advance: choice
      ? { some: !!rules?.advance_some, all: !!rules?.advance_all, remaining: count - current }
      : undefined,
  };
  return {
    active,
    choice,
    invalid,
    label,
    extras,
    changed: !!(
      (selected === null && terms?.sessions) ||
      (choice?.sessions && choice.sessions !== terms?.sessions) ||
      (active.length && choice?.sessions)
    ),
  };
}

export function DeskCoursePicker({
  tools,
  policy,
  courses,
  selection,
  onChange,
}: {
  tools: HTMLDivElement | null;
  policy: Policy;
  courses: DeskCourse[];
  selection: ReturnType<typeof resolveCourse>;
  onChange: (v: CourseChoice | null) => void;
}) {
  const [dialog, setDialog] = useState<"choose" | "history" | null>(null);
  const [draft, setDraft] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const terms = policy.course_defaults;
  const canCreate = !!terms.sessions || terms.allow_custom;

  const close = () => {
    setDialog(null);
    setDraft(null);
  };
  const create = (count: number) => onChange({ sessions: count, policy_version: policy.version });
  const changeable = terms.sessions ? terms.allow_count : terms.allow_custom;
  return (
    <>
      {tools &&
        createPortal(
          <Button variant="ghost" icon="catalog" onClick={() => setDialog("choose")}>
            دوره درمانی
          </Button>,
          tools,
        )}
      {(selection.choice||selection.invalid)&&<div className="desk-course-bar">
        <span>
          {selection.active.length > 1 && selection.invalid
            ? `${selection.active.length} دوره فعال برای این خدمت`
            : selection.label}
        </span>
        {selection.choice?.sessions !== undefined && changeable && (
          <label>
            تعداد جلسات{" "}
            <input
              type="number"
              min={1}
              max={100}
              value={selection.choice.sessions || ""}
              className="ds-input"
              onChange={(e) => create(+e.target.value)}
            />
          </label>
        )}
        <div className="flex flex-wrap gap-1">
          <Button
            size="sm"
            variant="ghost"
            icon="layers"
            className={selection.changed ? "visit-changed" : ""}
            onClick={() => setDialog("choose")}
            data-testid="desk-course"
          >
            انتخاب دوره
          </Button>
        </div>
      </div>}
      {courses.length > 0 && (
        <Button className="visit-history" size="sm" variant="ghost" onClick={() => setDialog("history")}>
          پرونده دوره‌ها
        </Button>
      )}
      <Dialog
        open={!!dialog}
        title={dialog === "history" ? "پرونده دوره‌های این خدمت" : "انتخاب دوره درمانی"}
        onClose={close}
      >
        <div className="visit-courses space-y-3 text-sm">
          {(dialog === "history" ? courses : selection.active).map((c) => (
            <section className="ds-card p-4" key={c.id}>
              <Card c={c} />
              {dialog === "choose" && (
                <Button
                  onClick={() => {
                    onChange({ course_id: c.id });
                    close();
                  }}
                >
                  ادامه دوره {c.number}
                </Button>
              )}
            </section>
          ))}
          {dialog === "choose" && (
            <>
              {!canCreate && !courses.length && <p className="ds-hint">برای این خدمت دوره‌ای تعریف نشده است. مدیر می‌تواند در تنظیمات خدمت، دوره را فعال کند.</p>}
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="ghost"
                  onClick={() => {
                    onChange(null);
                    close();
                  }}
                >
                  مراجعه تک‌جلسه‌ای
                </Button>
                {canCreate && (
                  <Button
                    variant="subtle"
                    icon="plus"
                    onClick={() => {
                      setDraft(draft ?? terms.sessions ?? 1);
                      requestAnimationFrame(() => {
                        input.current?.scrollIntoView({ block: "center" });
                        input.current?.select();
                      });
                    }}
                  >
                    ایجاد دوره مستقل جدید
                  </Button>
                )}
              </div>
              {draft !== null && (
                <section className="ds-card p-4 space-y-3">
                  <b>پیش‌نویس دوره مستقل</b>
                  {selection.active.length > 0 && <p>دوره‌های قبلی حفظ می‌شوند.</p>}
                  <label className="block">
                    تعداد جلسات
                    <input
                      ref={input}
                      className="ds-input"
                      type="number"
                      min={1}
                      max={100}
                      readOnly={!changeable}
                      value={draft || ""}
                      onChange={(e) => setDraft(+e.target.value)}
                    />
                  </label>
                  <Button
                    disabled={!Number.isInteger(draft) || draft < 1 || draft > 100}
                    onClick={() => {
                      create(draft);
                      close();
                    }}
                  >
                    تأیید دوره مستقل
                  </Button>
                </section>
              )}
            </>
          )}
        </div>
      </Dialog>
    </>
  );
}

export function VisitFollowups({ patientId, services }: { patientId: string; services: Service[] }) {
  const [open, setOpen] = useState(false);
  const query = useApiQuery<{ items: DeskCourse[] }>(
    open ? `/api/v1/courses/patients/${patientId}` : null,
    "دریافت دوره‌های بیمار ناموفق بود",
  );
  const active = query.data?.items.filter((course) => course.status === "ACTIVE");
  return (
    <>
      <Button variant="subtle" data-testid="visit-followups" onClick={() => setOpen(true)}>
        پیگیری دوره‌های فعال
      </Button>
      <Dialog open={open} title="پیگیری دوره‌های فعال" onClose={() => setOpen(false)}>
        <div className="visit-courses space-y-3 text-sm">
          {query.error ? (
            <Button variant="ghost" onClick={query.reload}>
              {query.error.message} · تلاش مجدد
            </Button>
          ) : !active ? (
            <p role="status">در حال دریافت دوره‌ها…</p>
          ) : !active.length ? (
            <p>این بیمار دورهٔ فعال ندارد.</p>
          ) : (
            active.map((c) => (
              <section key={c.id} className="ds-card p-4 space-y-2">
                <h3 className="ds-section-title">
                  {services.find((s) => s.id === c.service_id)?.service_name ?? "دوره درمانی"}
                </h3>
                <Card c={c} />
              </section>
            ))
          )}
        </div>
      </Dialog>
    </>
  );
}
