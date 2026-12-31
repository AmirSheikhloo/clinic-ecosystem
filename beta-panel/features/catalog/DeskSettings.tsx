"use client";
import { useState } from "react";
import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { apiJson } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import type { Policy, Terms } from "../reception/types";

const switches = [
  ["allow_custom", "ایجاد دوره برای خدمت بدون تعداد پیش‌فرض"],
  ["allow_count", "تغییر تعداد پیش‌فرض در پذیرش"],
  ["same_provider", "ادامه فقط با همان درمانگر"],
  ["reminders", "یادآوری موعد پیشنهادی در محیط آزمایشی"],
  ["appointment_reminder", "یادآوری نوبت قطعی"],
  ["absence_followup", "پیگیری عدم مراجعه"],
  ["recurring_followup", "یادآوری خدمت تکرارشونده بدون دوره"],
  ["deduct_cancel", "کسر جلسه در صورت لغو"],
  ["deduct_absence", "کسر جلسه در صورت عدم مراجعه"],
  ["advance_some", "پیشنهاد پیش‌پرداخت چند جلسه"],
  ["advance_all", "پیشنهاد پیش‌پرداخت همه جلسات باقی‌مانده"],
] as const;

export function DeskSettings({
  services,
  onSaved,
}: {
  onSaved?: () => void;
  services: { id: string; service_name: string; is_active: boolean }[];
}) {
  const [open, show] = useState(false);
  const [id, select] = useState("");
  const [busy, lock] = useState(false);
  const [saved, notify] = useState("");
  const path = "/api/v1/desk-policy/" + id;
  const q = useApiQuery<Policy>(open && id ? path : null);
  return (
    <>
      <Button
        variant="subtle"
        data-testid="desk-settings"
        onClick={() => {
          show(true);
          select("");
          notify("");
        }}
      >
        {onSaved ? "تنظیمات مدیر" : "تنظیمات پذیرش و دوره"}
      </Button>
      <Dialog
        open={open}
        title="تنظیمات پذیرش و دوره"
        size="lg"
        onClose={() => {
          if (!busy) show(false);
        }}
      >
        <label className="ds-field-label">
          خدمت
          <select
            className="ds-input"
            disabled={busy}
            data-testid="policy-service"
            value={id}
            onChange={(e) => {
              select(e.target.value);
              notify("");
            }}
          >
            <option value="">انتخاب خدمت</option>
            {services
              .filter((s) => s.is_active)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.service_name}
                </option>
              ))}
          </select>
        </label>
        <p role="status">{saved}</p>
        {id &&
          (q.error ? (
            <Button onClick={q.reload}>دریافت دوباره تنظیمات</Button>
          ) : q.loading || !q.data ? (
            "در حال دریافت…"
          ) : (
            <Editor
              key={id + ":" + q.data.version}
              path={path}
              initial={q.data}
              busy={busy}
              lock={lock}
              done={() => {
                onSaved?.();
                notify("تنظیمات ذخیره شد.");
                q.reload();
              }}
            />
          ))}
      </Dialog>
    </>
  );
}
function Editor({
  path,
  initial,
  lock,
  busy,
  done,
}: {
  path: string;
  initial: Policy;
  lock: (v: boolean) => void;
  busy: boolean;
  done: () => void;
}) {
  const [p, set] = useState(initial);
  const [error, fail] = useState("");
  const t = p.course_defaults;
  const update = (delta: Partial<Terms>) => set({ ...p, course_defaults: { ...t, ...delta } });
  const numeric = (
    label: string,
    n: number | null,
    min: number,
    max: number,
    change: (v: number) => void,
    optional = false,
  ) => (
    <label>
      {label}
      <input
        className="ds-input"
        type="number"
        min={min}
        max={max}
        required={!optional}
        value={n ?? ""}
        onChange={(e) => change(+e.target.value)}
      />
    </label>
  );
  return (
    <form
      className="mt-4 text-sm space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        lock(true);
        fail("");
        try {
          const result = await apiJson<Policy>(path, {
            method: "PUT",
            body: p,
            idempotencyKey: crypto.randomUUID(),
            fallbackMessage: "ذخیره ناموفق بود.",
          });
          if (result.ok) done();
          else
            fail(
              result.status === 409 ? "تنظیمات تغییر کرده است. خدمت را دوباره انتخاب کنید." : result.message,
            );
        } finally {
          lock(false);
        }
      }}
    >
      <fieldset disabled={busy} className="space-y-3">
        <label>
          نوبت‌دهی
          <select
            className="ds-input"
            value={p.mode}
            onChange={(e) => set({ ...p, mode: e.target.value as Policy["mode"] })}
          >
            <option value="FREE">آزاد در پذیرش</option>
            <option value="SHARED">ظرفیت مشترک با سایت و ربات</option>
            <option value="SEPARATE">ظرفیت جدا برای پذیرش</option>
          </select>
        </label>
        {p.mode !== "FREE" && (
          <div className="grid gap-3 sm:grid-cols-2">
            {numeric("ظرفیت هر بازه", p.capacity, 1, 1000, (capacity) => set({ ...p, capacity }))}
            {p.mode === "SEPARATE" &&
              numeric("سهم مشترک سایت و ربات", p.online_capacity, 1, 1000, (online_capacity) =>
                set({ ...p, online_capacity }),
              )}
            {(["first_minute", "last_minute"] as const).map((key, i) => (
              <label key={key}>
                {i ? "پایان" : "شروع"} بازه به وقت تهران
                <input
                  type="time"
                  required
                  className="ds-input"
                  value={new Date((p[key] % 1440) * 60000).toISOString().slice(11, 16)}
                  onChange={(e) => {
                    const [h, m] = e.target.value.split(":").map(Number);
                    if (Number.isFinite(m)) set({ ...p, [key]: h * 60 + m || (i ? 1440 : 0) });
                  }}
                />
              </label>
            ))}
          </div>
        )}
        <h3 className="ds-section-title">پیش‌فرض دوره‌های جدید</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          {numeric("تعداد جلسات (اختیاری)", t.sessions, 1, 100, (v) => update({ sessions: v || null }), true)}
          {numeric(
            "اعتبار به روز (اختیاری)",
            t.validity_days,
            1,
            3650,
            (v) => update({ validity_days: v || null }),
            true,
          )}
          <label>
            مبنای موعد
            <select
              className="ds-input"
              value={t.scheduling_mode}
              onChange={(e) => update({ scheduling_mode: e.target.value as Terms["scheduling_mode"] })}
            >
              <option value="ROLLING">آخرین مراجعه انجام‌شده</option>
              <option value="FIXED">برنامه ثابت</option>
            </select>
          </label>
          <label>
            واحد فاصله
            <select
              className="ds-input"
              value={t.interval_kind}
              onChange={(e) => update({ interval_kind: e.target.value as Terms["interval_kind"] })}
            >
              <option value="FIXED_DAYS">روز</option>
              <option value="JALALI_CALENDAR_MONTH">ماه شمسی</option>
            </select>
          </label>
          {numeric("فاصله جلسات", t.interval_value, 1, 366, (interval_value) => update({ interval_value }))}
          {(t.reminders || t.recurring_followup) &&
            numeric("چند روز پیش از موعد", t.lead, 0, 30, (lead) => update({ lead }))}
          {switches.map(([key, label]) => (
            <label key={key} className="flex items-center gap-2">
              <input
                type="checkbox"
                className="ds-check"
                checked={t[key]}
                onChange={(e) => update({ [key]: e.target.checked })}
              />
              {label}
            </label>
          ))}
        </div>
        {(t.reminders || t.appointment_reminder || t.absence_followup || t.recurring_followup) && (
          <div className="grid gap-3 sm:grid-cols-2">
            <label>
              ساعت یادآوری به وقت تهران
              <input
                type="time"
                className="ds-input"
                required
                value={new Date(t.send_minute * 60000).toISOString().slice(11, 16)}
                onChange={(e) => {
                  const [h, m] = e.target.value.split(":").map(Number);
                  if (Number.isFinite(m)) update({ send_minute: h * 60 + m });
                }}
              />
            </label>
            {t.appointment_reminder &&
              numeric("چند روز قبل از نوبت", t.appointment_lead, 0, 30, (appointment_lead) =>
                update({ appointment_lead }),
              )}
            {t.absence_followup && (
              <>
                {numeric("فاصله پیگیری به روز", t.absence_spacing, 1, 90, (absence_spacing) =>
                  update({ absence_spacing }),
                )}
                {numeric("حداکثر دفعات پیگیری", t.absence_attempts, 1, 10, (absence_attempts) =>
                  update({ absence_attempts }),
                )}
              </>
            )}
            <p className="ds-hint sm:col-span-2">
              پیام‌ها فقط در صف آزمایشی ثبت می‌شوند. ساعت سکوت و انصراف بیمار رعایت می‌شود.
            </p>
          </div>
        )}
        <p className="ds-hint">
          پیش‌پرداخت به اعتبار ریالی بیمار افزوده می‌شود. تعرفه هر جلسه در زمان مراجعه تعیین می‌شود.
        </p>
      </fieldset>
      {error && (
        <p role="alert" className="ds-field-error">
          {error}
        </p>
      )}
      <Button type="submit" data-testid="policy-save" loading={busy}>
        ذخیره تنظیمات
      </Button>
    </form>
  );
}
