"use client";

import type { CSSProperties } from "react";

type Props<T extends string> = {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
};

export function SegmentedControl<T extends string>({ label, value, options, onChange, disabled }: Props<T>) {
  const selected = options.findIndex(option => option.value === value);
  return (
    <div role="group" aria-label={label} className="ds-segmented ds-segmented-motion"
      style={{ "--ds-segment-count": options.length, "--ds-segment-selected": selected } as CSSProperties}>
      {options.map((option, index) => (
        <button key={option.value} type="button" aria-pressed={value === option.value} disabled={disabled}
          onClick={() => { if (value !== option.value) onChange(option.value); }}
          onKeyDown={event => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const track = event.currentTarget.parentElement!;
            const rtl = getComputedStyle(track).direction === "rtl";
            const step = (event.key === "ArrowLeft") === rtl ? 1 : -1;
            const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 :
              (index + step + options.length) % options.length;
            onChange(options[next].value);
            track.querySelectorAll("button")[next]?.focus();
          }}>{option.label}</button>
      ))}
    </div>
  );
}
