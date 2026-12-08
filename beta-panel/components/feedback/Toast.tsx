"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useDialogToastSlot } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import type { IconName } from "@/components/ui/icon-paths";

import { enqueueToast, isPersistentToast, toastWindow, type ToastTone } from "./toast-queue";
export type { ToastTone } from "./toast-queue";
type ToastOptions = { href?: string; dedupeKey?: string; action?: { label: string; run: () => void }; undoAt?: HTMLElement };
type ToastClock = { total: number; remaining: number };
type ToastItem = ToastOptions & { id: number; tone: ToastTone; message: string; clock?: ToastClock; leaving: boolean };

type ToastApi = {
  notify: (tone: ToastTone, message: string, opts?: ToastOptions) => void;
  resolve: (dedupeKey: string) => void;
  success: (message: string) => void;
  failure: (message: string) => void;
};

const NOOP: ToastApi = { notify: () => {}, resolve: () => {}, success: () => {}, failure: () => {} };
const ToastContext = createContext<ToastApi>(NOOP);

const LIFETIME_MS: Record<ToastTone, number | undefined> = { ok: 3000, info: 4500, danger: undefined, warning: 7500 };
const LEAVE_MS = 200;
const ICON: Record<ToastTone, IconName> = { ok: "success", danger: "alert", info: "info", warning: "alert" };
const TONE_CLASS: Record<ToastTone, string> = { ok: "ds-toast-ok", danger: "ds-toast-danger", info: "ds-toast-info", warning: "ds-toast-warning" };

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const [showQueue, setShowQueue] = useState(false);
  const nextId = useRef(1);
  const slot = useDialogToastSlot();

  const dismiss = useCallback((id: number, immediate = false) => {
    const remove = () => setItems((current) => current.filter((item) => item.id !== id));
    if (immediate) {
      remove();
      return;
    }
    setItems((current) => current.map((item) => (item.id === id ? { ...item, leaving: true } : item)));
    window.setTimeout(remove, LEAVE_MS);
  }, []);

  const notify = useCallback(
    (tone: ToastTone, message: string, opts?: ToastOptions) => {
      const id = nextId.current++;
      const event = { id, tone, message, ...opts, leaving: false };
      const duration = isPersistentToast(event) ? undefined : event.undoAt ? 10_000 : LIFETIME_MS[tone];
      setItems((current) => enqueueToast(current, {
        ...event, clock: duration ? { total: duration, remaining: duration } : undefined,
      }));
    },
    [],
  );

  const resolve = useCallback((dedupeKey: string) => {
    setItems(current => current.filter(item => item.dedupeKey!==dedupeKey));
  }, []);

  const api = useMemo<ToastApi>(
    () => ({
      notify, resolve,
      success: (message) => notify("ok", message),
      failure: (message) => notify("danger", message),
    }),
    [notify,resolve],
  );

  const {visible,waiting}=toastWindow(items);
  const undo = items.find(item => item.undoAt);
  const region = visible.length > 0 ? (
    <div className={`ds-toast-region${slot ? " ds-toast-region-in-dialog" : ""}`} data-testid="toast-region"
      data-expanded={showQueue || undefined} role="region" aria-label="اعلان‌ها" tabIndex={showQueue ? 0 : undefined}>
      {waiting>0 || showQueue ? <button type="button" className="ds-toast-queued" aria-expanded={showQueue}
        data-testid="toast-queued" onClick={()=>setShowQueue(open=>!open)}>
        {showQueue ? "نمایش اعلان‌های کمتر" : `نمایش ${waiting} اعلان دیگر`}
      </button> : null}
      {(showQueue ? items.filter(item=>!item.undoAt) : visible).map((item) => <ToastCard key={item.id} item={item} dismiss={dismiss} />)}
    </div>
  ) : null;
  return (
    <ToastContext.Provider value={api}>
      {children}
      {slot && region ? createPortal(region, slot) : region}
      {undo?.undoAt?.isConnected ? createPortal(
        <div className="ds-toast-region-local" aria-label="اعلان فیلترهای نوبت" role="region">
          <ToastCard key={undo.id} item={undo} dismiss={dismiss} />
        </div>, undo.undoAt,
      ) : null}
    </ToastContext.Provider>
  );
}

function ToastCard({ item, dismiss }: { item: ToastItem; dismiss: (id: number, immediate?: boolean) => void }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const progress = useRef<HTMLSpanElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const paused = hovered || focused;
  const { clock, id, leaving } = item;

  useEffect(() => {
    const bar = progress.current;
    if (!bar || !clock) return;
    const fraction = leaving ? 1 : 1 - clock.remaining / clock.total;
    bar.style.transform = `scaleX(${fraction})`;
    if (paused || leaving) return;
    const start = performance.now();
    const reduced = document.documentElement.dataset.motion === "reduced" ||
      matchMedia("(prefers-reduced-motion: reduce)").matches;
    const animation = bar.animate(
      [{ transform: `scaleX(${fraction})` }, { transform: "scaleX(1)" }],
      { duration: clock.remaining, fill: "forwards",
        easing: reduced ? "steps(3, end)" : "linear" },
    );
    const timer = window.setTimeout(() => dismiss(id), clock.remaining);
    return () => {
      window.clearTimeout(timer);
      animation.cancel();
      clock.remaining = Math.max(0, clock.remaining - (performance.now() - start));
    };
  }, [clock, dismiss, id, leaving, paused]);

  function close() {
    const card = cardRef.current;
    if (card?.contains(document.activeElement)) {
      const previous = previousFocus.current;
      const dialog = card.closest<HTMLElement>('[role="dialog"]');
      if (previous?.isConnected && (!dialog || dialog.contains(previous))) previous.focus({ preventScroll: true });
      else (dialog ?? item.undoAt?.querySelector<HTMLElement>("input"))?.focus({ preventScroll: true });
    }
    dismiss(id, true);
  }

  return (
    <div
      ref={cardRef}
      data-testid="toast-item"
      className={`ds-toast ${TONE_CLASS[item.tone]}${item.undoAt ? " ds-toast-undo" : ""}${item.leaving ? " ds-toast-leaving" : ""}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      data-toast-tone={item.tone}
      onFocus={(event) => {
        if (event.relatedTarget instanceof HTMLElement && !event.currentTarget.contains(event.relatedTarget)) {
          previousFocus.current = event.relatedTarget;
        }
        setFocused(true);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <Icon name={ICON[item.tone]} size="sm" className="ds-toast-icon" />
      <span className="min-w-0 flex-1 break-words" role={item.tone === "danger" ? "alert" : "status"}>
        {item.href ? (
          <a href={item.href} className="underline-offset-2 hover:underline" data-testid="toast-link"
            onClick={() => dismiss(id, true)}>{item.message}</a>
        ) : item.message}
      </span>
      {item.action ? <button type="button" className={`ds-btn ds-btn-sm ${item.undoAt ? "ds-toast-undo-action" : "ds-btn-subtle"}`} disabled={item.leaving}
        onClick={() => { item.action?.run(); close(); }}>
        {item.undoAt ? <Icon name="refresh" size="sm" /> : null}{item.action.label}
      </button> : null}
      <button type="button" className="ds-toast-close" aria-label="بستن اعلان"
        onClick={close} disabled={item.leaving}>
        <Icon name="close" size="sm" />
      </button>
      {clock ? <span className="ds-toast-progress" ref={progress} aria-hidden="true" data-testid="toast-progress" /> : null}
    </div>
  );
}

export function useToast(): ToastApi {
  return useContext(ToastContext);
}
