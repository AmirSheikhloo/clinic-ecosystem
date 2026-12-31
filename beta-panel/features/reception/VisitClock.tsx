"use client";
import { useRef, useState } from "react";
import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { normalizeInputDigits } from "@/lib/format/digits";
import type { Availability } from "./types";

type Props = {
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  availability?: Availability | null;
};
export function VisitClock({ value, onChange, disabled, availability }: Props) {
  const minute = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string[]>(["", ""]);
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const parts = value ? value.split(":") : draft;
  function update(index: number, raw: string) {
    const clean = normalizeInputDigits(raw).trim();
    if (!/^\d{0,2}$/.test(clean) || Number(clean) > (index ? 59 : 23)) return;
    const next = [...parts];
    next[index] = clean;
    setDraft(next);
    onChange(next.every((x) => x.length === 2) ? next.join(":") : "");
    if (index === 0 && clean.length === 2) {
      minute.current?.focus();
      minute.current?.select();
    }
  }
  if (availability && availability.mode !== "FREE") {
    const slots = availability.slots;
    const count = Math.max(1, Math.ceil(slots.length / 20));
    return (
      <div>
        <span className="ds-field-label">
          ساعت <small>ظرفیت‌دار</small>
        </span>
        <button
          className="ds-input"
          type="button"
          data-testid="desk-slot-picker"
          onClick={() => {
            setPage(Math.max(0, Math.floor(slots.findIndex((s) => s.time === value) / 20)));
            setOpen(true);
          }}
          disabled={disabled}
        >
          {value || "انتخاب ساعت"}
        </button>
        <Dialog
          title="ساعت مراجعه"
          open={open}
          onClose={() => setOpen(false)}
          footer={
            <Button
              variant="ghost"
              onClick={() => {
                onChange("");
                setOpen(false);
              }}
            >
              پاک کردن ساعت
            </Button>
          }
        >
          <div className="grid grid-cols-4 gap-3" dir="ltr">
            {slots.slice(page * 20, page * 20 + 20).map((s) => (
              <button
                type="button"
                key={s.time}
                disabled={!s.available}
                aria-pressed={value === s.time}
                className="visit-slot"
                onClick={() => {
                  onChange(s.time);
                  setOpen(false);
                }}
              >
                {s.time}
                <small>{s.available ? `${s.available} جای خالی` : "تکمیل"}</small>
              </button>
            ))}
          </div>
          {count > 1 && (
            <div className="flex items-center justify-between mt-4">
              <Button variant="ghost" disabled={!page} onClick={() => setPage(page - 1)}>
                قبلی
              </Button>
              {page + 1} از {count}
              <Button variant="ghost" disabled={page + 1 === count} onClick={() => setPage(page + 1)}>
                بعدی
              </Button>
            </div>
          )}
        </Dialog>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <span className="ds-field-label">ساعت مراجعه</span>
      <div className="visit-clock" dir="ltr" data-testid="appointment-start-time">
        {[0, 1].map((i) => (
          <input
            key={i}
            ref={i ? minute : undefined}
            inputMode="numeric"
            autoComplete="off"
            aria-label={i ? "دقیقه" : "ساعت"}
            data-testid={i ? "visit-minute" : "visit-hour"}
            disabled={disabled}
            value={parts[i]}
            maxLength={2}
            placeholder={i ? "MM" : "HH"}
            onFocus={(e) => e.target.select()}
            onClick={(e) => e.currentTarget.select()}
            onChange={(e) => update(i, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (!i) minute.current?.focus();
              }
            }}
            onPaste={(e) => {
              e.preventDefault();
              const v = normalizeInputDigits(e.clipboardData.getData("text")).trim();
              if (/^([01]\d|2[0-3]):?[0-5]\d$/.test(v)) {
                const a = [v.slice(0, 2), v.slice(-2)];
                setDraft(a);
                onChange(a.join(":"));
                minute.current?.focus();
              } else update(i, v);
            }}
          />
        ))}
        <b aria-hidden>:</b>
      </div>
      {!value && <span className="ds-field-error">ساعت و دقیقه را کامل کنید.</span>}
    </div>
  );
}
