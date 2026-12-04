"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useDialogToastSlot } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import type { IconName } from "@/components/ui/icon-paths";

export type ToastTone = "ok" | "danger" | "info" | "warning";
type ToastItem = { id: number; tone: ToastTone; message: string; href?: string; action?: { label: string; run: () => void }; leaving: boolean };

type ToastApi = {
  notify: (tone: ToastTone, message: string, opts?: { href?: string; action?: { label: string; run: () => void } }) => void;
  success: (message: string) => void;
  failure: (message: string) => void;
};

const NOOP: ToastApi = { notify: () => {}, success: () => {}, failure: () => {} };
const ToastContext = createContext<ToastApi>(NOOP);

const LIFETIME_MS: Record<ToastTone, number> = { ok: 5000, info: 5000, danger: 9000, warning: 9000 };
const LEAVE_MS = 180;
const MAX_VISIBLE = 4;
const ICON: Record<ToastTone, IconName> = { ok: "success", danger: "alert", info: "info", warning: "alert" };
const TONE_CLASS: Record<ToastTone, string> = { ok: "ds-toast-ok", danger: "ds-toast-danger", info: "ds-toast-info", warning: "ds-toast-warning" };
const TONE_COLOR: Record<ToastTone, string> = {
  ok: "text-[var(--ds-success)]",
  danger: "text-[var(--ds-danger)]",
  info: "text-[var(--ds-info)]",
  warning: "text-[var(--ds-finance-review-fg)]",
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const slot = useDialogToastSlot();

  const dismiss = useCallback((id: number) => {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, leaving: true } : item)));
    window.setTimeout(() => setItems((current) => current.filter((item) => item.id !== id)), LEAVE_MS);
  }, []);

  const notify = useCallback(
    (tone: ToastTone, message: string, opts?: { href?: string; action?: { label: string; run: () => void } }) => {
      const id = nextId.current++;
      setItems((current) => [
        ...current.filter((item) => item.tone !== tone || item.message !== message || item.href !== opts?.href)
          .slice(-(MAX_VISIBLE - 1)),
        { id, tone, message, href: opts?.href, action: opts?.action, leaving: false },
      ]);
    },
    [],
  );

  const api = useMemo<ToastApi>(
    () => ({
      notify,
      success: (message) => notify("ok", message),
      failure: (message) => notify("danger", message),
    }),
    [notify],
  );

  const region = items.length > 0 ? (
    <div className={`ds-toast-region${slot ? " ds-toast-region-in-dialog" : ""}`} data-testid="toast-region">
      {items.map((item) => <ToastCard key={item.id} item={item} dismiss={dismiss} />)}
    </div>
  ) : null;
  return (
    <ToastContext.Provider value={api}>
      {children}
      {slot && region ? createPortal(region, slot) : region}
    </ToastContext.Provider>
  );
}

function ToastCard({ item, dismiss }: { item: ToastItem; dismiss: (id: number) => void }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const remaining = useRef(item.action ? 10000 : LIFETIME_MS[item.tone]);
  useEffect(() => {
    if (hovered || focused || item.leaving) return;
    const start = performance.now();
    const timer = window.setTimeout(() => dismiss(item.id), Math.max(0, remaining.current));
    return () => {
      window.clearTimeout(timer);
      remaining.current -= performance.now() - start;
    };
  }, [dismiss, focused, hovered, item.id, item.leaving]);

  return (
    <div
      data-testid="toast-item"
      className={`ds-toast ${TONE_CLASS[item.tone]}${item.leaving ? " ds-toast-leaving" : ""}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <Icon name={ICON[item.tone]} size="sm" className={`mt-1 ${TONE_COLOR[item.tone]}`} />
      <span className="min-w-0 flex-1 break-words" role={item.tone === "danger" ? "alert" : "status"}>
        {item.href ? (
          <a href={item.href} className="underline-offset-2 hover:underline" data-testid="toast-link"
            onClick={() => dismiss(item.id)}>{item.message}</a>
        ) : item.message}
      </span>
      {item.action ? <button type="button" className="ds-btn ds-btn-subtle ds-btn-sm" disabled={item.leaving}
        onClick={() => { item.action?.run(); dismiss(item.id); }}>{item.action.label}</button> : null}
      <button type="button" className="ds-toast-close" aria-label="بستن اعلان" onClick={() => dismiss(item.id)}>
        <Icon name="close" size="sm" />
      </button>
    </div>
  );
}

export function useToast(): ToastApi {
  return useContext(ToastContext);
}
