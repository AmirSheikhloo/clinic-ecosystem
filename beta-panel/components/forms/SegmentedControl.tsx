"use client";

import { Icon } from "@/components/ui/Icon";
import type { IconName } from "@/components/ui/icon-paths";

import { useRef, type CSSProperties, type KeyboardEvent } from "react";

export type SegmentedOption<T extends string> = { value: T; label: string; testId?: string; icon?: IconName };

type Props<T extends string> = {
  label: string;
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
  testId?: string;
  disabled?: boolean;
  animated?: boolean;
  required?: boolean;
  invalid?: boolean;
};

/** Single-choice radio group with roving tabindex and arrow-key navigation (RTL-aware). */
export function SegmentedControl<T extends string>({ label, value, options, onChange, testId, disabled = false, animated = true, required, invalid }: Props<T>) {
  const selectedIndex = options.findIndex(option => option.value === value);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  function onKeyDown(event: KeyboardEvent, index: number) {
    const rtl = document.documentElement.dir === "rtl";
    const forward = event.key === (rtl ? "ArrowLeft" : "ArrowRight") || event.key === "ArrowDown";
    const backward = event.key === (rtl ? "ArrowRight" : "ArrowLeft") || event.key === "ArrowUp";
    if (!forward && !backward) return;
    event.preventDefault();
    const next = (index + (forward ? 1 : -1) + options.length) % options.length;
    onChange(options[next].value);
    refs.current[next]?.focus();
  }

  return (
    <div role="radiogroup" aria-label={label} aria-required={required} aria-invalid={invalid} className={`ds-segmented${animated ? " ds-segmented-motion desk-segmented" : ""}`} data-unselected={selectedIndex < 0 || undefined} style={animated ? {"--ds-segment-count": options.length, "--ds-segment-selected": selectedIndex} as CSSProperties : undefined} data-testid={testId}>
      {options.map((option, index) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            ref={(node) => {
              refs.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected || (!options.some(item=>item.value===value) && index===0) ? 0 : -1}
            disabled={disabled}
            data-testid={option.testId}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {option.icon ? <><Icon name={option.icon} size="sm" className="ds-segment-icon" /><span className="ds-segment-label">{option.label}</span></> : option.label}
          </button>
        );
      })}
    </div>
  );
}
