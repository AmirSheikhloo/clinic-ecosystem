"use client";

import { useCallback, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { toLatinDigits } from "@/lib/format/digits";
import { Icon } from "@/components/ui/Icon";
import type { IconName } from "@/components/ui/icon-paths";
import { Popover } from "@/components/ui/Popover";

export type SelectOption = { value: string; label: string; icon?: IconName; tone?: string };

type Props = {
  label?: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  searchable?: boolean;
  disabled?: boolean;
  className?: string;
  testId?: string;
  emptyLabel?: string;
};

/** Shared custom select — viewport-aware Floating UI panel, RTL-friendly, keyboard accessible. */
export function SelectMenu({
  label,
  value,
  options,
  onChange,
  placeholder = "انتخاب کنید",
  searchable = false,
  disabled,
  className = "",
  testId,
  emptyLabel = "موردی نیست",
}: Props) {
  const listId = useId();
  const triggerWrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const optionsRef = useRef<HTMLUListElement>(null);
  const keyboardOpening = useRef(false);
  const selected = options.find((o) => o.value === value);
  const filtered = useMemo(() => {
    const q = toLatinDigits(query.trim());
    if (!searchable || !q) return options;
    return options.filter((o) => toLatinDigits(o.label).includes(q) || toLatinDigits(o.value).includes(q));
  }, [options, query, searchable]);

  const bindOptions = useCallback((node: HTMLUListElement | null) => {
    optionsRef.current = node;
    if (!node || !keyboardOpening.current || searchable) return;
    keyboardOpening.current = false;
    node.querySelectorAll<HTMLButtonElement>('[role="option"]')[active]?.focus();
  }, [active, searchable]);

  function moveTo(index: number) {
    if (!filtered.length) return;
    const next = Math.max(0, Math.min(filtered.length - 1, index));
    setActive(next);
    optionsRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]')[next]?.focus();
  }

  function pick(next: string) {
    onChange(next);
    setOpen(false);
    setQuery("");
    triggerRef.current?.focus();
  }

  function onKeyDown(ev: KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (ev.key === "ArrowDown" || ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      keyboardOpening.current = true;
      setOpen(true);
      setActive(Math.max(0, filtered.findIndex((o) => o.value === value)));
    } else if (ev.key === "Escape") {
      setOpen(false);
    }
  }

  function onListKeyDown(ev: KeyboardEvent<HTMLDivElement>) {
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      moveTo(active + 1);
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      moveTo(active - 1);
    } else if (ev.key === "Enter" && filtered[active]) {
      ev.preventDefault();
      pick(filtered[active].value);
    } else if (ev.key === "Home") {
      ev.preventDefault();
      moveTo(0);
    } else if (ev.key === "End") {
      ev.preventDefault();
      moveTo(filtered.length - 1);
    }
  }

  return (
    <div className={`ds-select ${className}`.trim()} data-testid={testId}>
      {label ? <span className="ds-field-label mb-1 block text-sm">{label.endsWith(":") ? label : label + ":"}</span> : null}
      <div ref={triggerWrapRef}>
        <button
          ref={triggerRef}
          type="button"
          className="ds-select-trigger"
          aria-label={label || placeholder}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={listId}
          disabled={disabled}
          onClick={() => {
            keyboardOpening.current = false;
            setActive(Math.max(0, options.findIndex((o) => o.value === value)));
            setOpen((v) => !v);
          }}
          onKeyDown={onKeyDown}
        >
          {selected?.icon ? <span className="ds-menu-icon" data-tone={selected.tone}><Icon name={selected.icon} size="sm" /></span> : null}
          <span className={`min-w-0 flex-1 truncate text-start${selected ? "" : " text-[var(--ds-text-muted)]"}`}>
            {selected?.label || placeholder}
          </span>
          <Icon name="chevronDown" size="sm" className="text-[var(--ds-text-muted)]" />
        </button>
      </div>
      <Popover
        open={open}
        onClose={() => {
          setOpen(false);
          setQuery("");
        }}
        anchorRef={triggerWrapRef}
        returnFocusRef={triggerRef}
        label={label || placeholder}
        role="listbox"
        matchWidth
        animateExit
        testId={testId ? `${testId}-panel` : undefined}
        className="ds-select-panel"
      >
        <div id={listId} onKeyDown={onListKeyDown}>
          {searchable ? (
            <input
              className="ds-input ds-select-search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              placeholder="جستجو…"
              aria-label="جستجوی گزینه‌ها"
              autoFocus
            />
          ) : null}
          <ul ref={bindOptions} className="ds-select-options" role="presentation">
            {filtered.length === 0 ? <li className="ds-select-empty">{emptyLabel}</li> : null}
            {filtered.map((opt, idx) => (
              <li key={opt.value || "__empty"}>
                <button
                  type="button"
                  role="option"
                  aria-selected={opt.value === value}
                  tabIndex={idx === active ? 0 : -1}
                  className={`ds-select-option${opt.value === value ? " is-selected" : ""}`}
                  onClick={() => pick(opt.value)}
                  onFocus={() => setActive(idx)}
                >
                  {opt.icon ? <span className="ds-menu-icon" data-tone={opt.tone}><Icon name={opt.icon} size="sm" /></span> : null}
                  <span className="min-w-0">{opt.label}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </Popover>
    </div>
  );
}
