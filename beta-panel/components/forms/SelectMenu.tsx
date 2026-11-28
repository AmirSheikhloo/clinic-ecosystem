"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "@/components/ui/Icon";

export type SelectOption = { value: string; label: string };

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

/** Shared custom select — RTL-friendly, keyboard accessible, replaces native OS menus. */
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
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const selected = options.find((o) => o.value === value);
  const filtered = useMemo(() => {
    const q = query.trim();
    if (!searchable || !q) return options;
    return options.filter((o) => o.label.includes(q) || o.value.includes(q));
  }, [options, query, searchable]);

  useEffect(() => {
    if (!open) return;
    function onDoc(ev: MouseEvent) {
      if (!rootRef.current?.contains(ev.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  function pick(next: string) {
    onChange(next);
    setOpen(false);
    setQuery("");
  }

  function onKeyDown(ev: KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (ev.key === "ArrowDown" || ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      setOpen(true);
    } else if (ev.key === "Escape") {
      setOpen(false);
    }
  }

  return (
    <div className={`ds-select ${className}`.trim()} ref={rootRef} data-testid={testId}>
      {label ? <span className="ds-field-label mb-1 block text-sm">{label}</span> : null}
      <button
        type="button"
        className="ds-select-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={onKeyDown}
      >
        <span className={`min-w-0 flex-1 truncate text-start${selected ? "" : " text-[var(--ds-text-muted)]"}`}>
          {selected?.label || placeholder}
        </span>
        <Icon name="chevronDown" size="sm" className="text-[var(--ds-text-muted)]" />
      </button>
      {open ? (
        <div className="ds-select-panel" role="listbox" id={listId}>
          {searchable ? (
            <input
              className="ds-input ds-select-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="جستجو…"
              aria-label="جستجوی گزینه‌ها"
              autoFocus
            />
          ) : null}
          <ul className="ds-select-options">
            {filtered.length === 0 ? <li className="ds-select-empty">{emptyLabel}</li> : null}
            {filtered.map((opt) => (
              <li key={opt.value || "__empty"}>
                <button
                  type="button"
                  role="option"
                  aria-selected={opt.value === value}
                  className={`ds-select-option${opt.value === value ? " is-selected" : ""}`}
                  onClick={() => pick(opt.value)}
                >
                  {opt.label}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
