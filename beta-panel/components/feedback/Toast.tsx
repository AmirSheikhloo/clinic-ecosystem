"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { currentDialogSurface, dialogSurfaceForOrigin, DialogOrigin, findDialogSurface, useDialogSurface, type DialogSurface } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import type { IconName } from "@/components/ui/icon-paths";
import { enqueueToast, isPersistentToast, MAX_VISIBLE_TOASTS, spendToastTime, toastWindow, type ToastTone } from "./toast-queue";
import { toastPlacement } from "./toast-placement";

export type { ToastTone } from "./toast-queue";
type ToastOptions = {
  href?: string;
  dedupeKey?: string;
  action?: { label: string; run: () => void };
  timedUndo?: boolean;
  pageOrigin?: boolean;
};
type Origin = { epoch: number; route: string; surfaces: string[] };
type ToastItem = ToastOptions & {
  id: number; tone: ToastTone; message: string; origin: Origin; originKey: string;
  total?: number; remaining?: number; created: number; leaving: boolean; removeAt?: number;
};
export type ToastEmitter = {
  notify: (tone: ToastTone, message: string, opts?: ToastOptions) => void;
  success: (message: string) => void;
  failure: (message: string) => void;
  failureAfterClose: (uncertain: boolean) => void;
  isOriginOpen: () => boolean;
};
type ToastApi = ToastEmitter & {
  resolve: (dedupeKey: string) => void;
  capture: () => ToastEmitter;
  setScope: (scope: string | null) => void;
  setRoute: (route: string) => void;
};
type Context = { bind: (surface: string | null) => ToastApi };

const ToastContext = createContext<Context | null>(null);
const LIFETIME: Record<ToastTone, number | undefined> = { ok: 3000, info: 4500, danger: undefined, warning: 7500 };
const LEAVE_MS = 200;
const OPTIONAL_MAX_AGE = 120_000;
const ICON: Record<ToastTone, IconName> = { ok: "success", danger: "alert", info: "info", warning: "alert" };
const TONE: Record<ToastTone, string> = { ok: "ok", danger: "danger", info: "info", warning: "warning" };

function lineage(surface: DialogSurface | undefined): string[] {
  const ids: string[] = [];
  for (let current = surface; current; current = current.parent) ids.push(current.id);
  return ids;
}

function owner(item: ToastItem) {
  return item.origin.surfaces.find(id => findDialogSurface(id)?.panel?.isConnected) ?? null;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const [epoch, setEpoch] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [constrained, setConstrained] = useState<{ key: string; limit: number }>();
  const [host] = useState(() => typeof document === "undefined" ? null : document.createElement("div"));
  const politeLive = useRef<HTMLSpanElement>(null);
  const urgentLive = useRef<HTMLSpanElement>(null);
  const fence = useRef({ scope: "public" as string | null, route: "", epoch: 0 });
  const nextId = useRef(1);
  const seen = useRef(new Set<number>());
  const paused = useRef(new Set<number>());
  const spentActions = useRef(new Set<number>());
  const painted = useRef(new Set<number>());
  const region = useRef<HTMLDivElement>(null);
  const surface = useDialogSurface();

  const setScope = useCallback((scope: string | null) => {
    if (fence.current.scope === scope) return;
    fence.current.scope = scope;
    fence.current.epoch += 1;
    setEpoch(fence.current.epoch);
    setItems([]);
    setExpanded(false);
    if (politeLive.current) politeLive.current.textContent = "";
    if (urgentLive.current) urgentLive.current.textContent = "";
    painted.current.clear();
    seen.current.clear();
    paused.current.clear();
    spentActions.current.clear();
  }, []);

  const setRoute = useCallback((route: string) => {
    if (fence.current.route === route) return;
    fence.current.route = route;
    setItems(current => current.filter(item => !item.timedUndo && (!(item.action || item.href) || item.dedupeKey === "session-idle-warning")));
  }, []);

  const resolve = useCallback((dedupeKey: string) => {
    if (fence.current.epoch !== epoch) return;
    setItems(items => items.filter(item => item.dedupeKey !== dedupeKey));
  }, [epoch]);

  const bind = useCallback((contextSurface: string | null): ToastApi => {
    function capture(): ToastEmitter {
      const parent = contextSurface ? dialogSurfaceForOrigin(contextSurface) : currentDialogSurface();
      const captured = { epoch, route: fence.current.route, surfaces: lineage(parent) };
      function notify(tone: ToastTone, message: string, opts?: ToastOptions) {
        if (fence.current.epoch !== captured.epoch || !fence.current.scope) return;
        const origin = opts?.pageOrigin ? { ...captured, surfaces: [] } : captured;
        if (opts?.timedUndo && origin.route !== fence.current.route) return;
        const duration = opts?.timedUndo ? 10_000 : isPersistentToast({ tone, ...opts }) ? undefined : LIFETIME[tone];
        const item: ToastItem = {
          ...opts, id: nextId.current++, tone, message, origin, originKey: JSON.stringify(origin),
          total: duration, remaining: duration, created: performance.now(), leaving: false,
        };
        setItems(items => enqueueToast(items, item));
      }
      const isOriginOpen = () => fence.current.epoch === captured.epoch &&
        (!captured.surfaces.length || !!findDialogSurface(captured.surfaces[0])?.panel?.isConnected);
      return {
        notify, isOriginOpen,
        success: message => notify("ok", message),
        failure: message => notify("danger", message),
        failureAfterClose: uncertain => {
          if (!captured.surfaces.length || findDialogSurface(captured.surfaces[0])?.panel?.isConnected) return;
          notify("danger", uncertain
            ? "نتیجهٔ عملیات تأیید نشد. پیش از ثبت دوباره، سوابق همین عملیات را بررسی کنید."
            : "عملیات انجام نشد. برای بررسی، دوباره به بخش مربوط مراجعه کنید.");
        },
      };
    }
    return {
      capture, resolve, setScope, setRoute,
      notify: (...args) => capture().notify(...args),
      success: message => capture().success(message),
      failureAfterClose: uncertain => capture().failureAfterClose(uncertain),
      isOriginOpen: () => capture().isOriginOpen(),
      failure: message => capture().failure(message),
    };
  }, [epoch, resolve, setScope, setRoute]);

  const dismiss = useCallback((id: number) => setItems(current => current.filter(item => item.id !== id)), []);
  const active = useMemo(() => items.filter(item => owner(item) === (surface?.id ?? null)), [items, surface]);
  const placementKey = surface?.id ?? "page";
  const limit = constrained?.key === placementKey ? constrained.limit : MAX_VISIBLE_TOASTS;
  const { visible, waiting } = toastWindow(active, limit);
  const rendered = expanded ? toastWindow(active, active.length).visible : visible;
  const renderedCount = rendered.length;
  const hasItems = renderedCount > 0;
  const renderIds = rendered.map(item => item.id).join(",");

  useEffect(() => {
    if (!hasItems && !items.length) return;
    let last = performance.now();
    function tick() {
      const now = performance.now();
      const elapsed = now - last;
      last = now;
      const shown = new Set(painted.current);
      const stopped = new Set(paused.current);
      const foreground = document.visibilityState === "visible" && document.hasFocus();
      setItems(existing => {
        let changed = false;
        const next = existing.flatMap(item => {
          if ((item.removeAt !== undefined && now >= item.removeAt) ||
              (item.total && now - item.created >= OPTIONAL_MAX_AGE)) {
            changed = true;
            return [];
          }
          if (item.remaining === undefined || item.leaving) return [item];
          const remaining = spendToastTime(item.remaining, elapsed, foreground && shown.has(item.id) && !stopped.has(item.id));
          if (remaining === item.remaining) return [item];
          changed = true;
          return [{ ...item, remaining, leaving: remaining === 0, removeAt: remaining === 0 ? now + LEAVE_MS : undefined }];
        });
        return changed ? next : existing;
      });
    }
    const timer = window.setInterval(tick, 40);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("blur", tick);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("blur", tick);
      window.removeEventListener("focus", tick);
    };
  }, [hasItems, items.length]);

  useLayoutEffect(() => {
    if (!host) return;
    const focused = host.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    host.classList.add("ds-toast-host");
    host.classList.toggle("ds-toast-host-dialog", !!surface);
    const destination = surface?.toastSlot ?? document.body;
    if (host.parentElement !== destination) {
      host.removeAttribute("data-toast-placed");
      host.querySelectorAll("[aria-live]").forEach(live => { live.textContent = ""; });
      paused.current.clear();
      destination.appendChild(host);
      if (focused?.isConnected && !focused.closest("[inert]")) focused.focus({ preventScroll: true });
    }
    return () => {
      // A disconnected dialog slot never owns the queue. Keep the portal node alive for the next host.
      if (!host.isConnected) document.body.appendChild(host);
    };
  }, [host, surface]);

  useEffect(() => () => { host?.remove(); }, [host]);

  useLayoutEffect(() => {
    const node = region.current;
    if (!host || !node || !hasItems) {
      painted.current.clear();
      return;
    }
    let frame = 0;
    let disposed = false;
    const announce = (shown: Set<number>) => {
      const unseen = Array.from(node.querySelectorAll<HTMLElement>("[data-toast-id]"))
        .filter(card => shown.has(Number(card.dataset.toastId)) && !seen.current.has(Number(card.dataset.toastId)));
      if (!unseen.length) return;
      unseen.forEach(card => seen.current.add(Number(card.dataset.toastId)));
      const message = (urgent: boolean) => unseen.filter(card => (card.dataset.toastTone === "danger") === urgent)
        .map(card => card.querySelector("[data-toast-message]")?.textContent ?? "").join(" · ");
      const polite = message(false);
      const urgent = message(true);
      if (polite && politeLive.current) politeLive.current.textContent = polite;
      if (urgent && urgentLive.current) urgentLive.current.textContent = urgent;
    };
    function measure() {
      if (disposed || !host || !node) return;
      if (surface?.panel?.getAnimations().some(animation => animation.playState === "running")) {
        host.removeAttribute("data-toast-placed");
        painted.current.clear();
        frame = requestAnimationFrame(measure);
        return;
      }
      const heights = new Map<number, number>();
      const heightForWidth = (width: number) => {
        const cached = heights.get(width);
        if (cached !== undefined) return cached;
        host.style.width = `${width}px`;
        const height = node.scrollHeight;
        heights.set(width, height);
        return height;
      };
      const width = document.documentElement.clientWidth - 32;
      const shape = toastPlacement(width, heightForWidth, expanded, renderedCount === 1, host, surface);
      host.toggleAttribute("data-toast-placed", Boolean(shape));
      if (surface?.panel) {
        surface.panel.style.setProperty("--toast-body-reserve", `${shape?.reserve ?? 0}px`);
      }
      if (!shape) {
        painted.current.clear();
        if (renderedCount > 1 && !expanded) setConstrained({ key: placementKey, limit: renderedCount - 1 });
        return;
      }
      host.dataset.anchor = shape.edge;
      host.style.setProperty("left", `${shape.left}px`);
      host.style.setProperty("top", `${shape.top}px`);
      host.style.setProperty("width", `${shape.width}px`);
      node.style.setProperty("--toast-available-height", `${shape.maxHeight}px`);
      node.toggleAttribute("data-toast-clipped", shape.clipped && !expanded);
      node.tabIndex = shape.clipped || expanded ? 0 : -1;
      const clip = node.getBoundingClientRect();
      const shown = new Set(Array.from(node.querySelectorAll<HTMLElement>("[data-toast-id]"))
        .filter(card => {
          const box = card.getBoundingClientRect();
          return box.top >= clip.top - 1 && box.bottom <= clip.bottom + 1;
        }).map(card => Number(card.dataset.toastId)));
      painted.current = shown;
      announce(shown);
    }
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    const resized = new ResizeObserver(schedule);
    resized.observe(node);
    const shell = document.querySelector(".ds-main");
    if (shell) resized.observe(shell);
    if (surface?.panel) resized.observe(surface.panel);
    const changed = new MutationObserver(events => {
      if (events.some(event => !host.contains(event.target))) schedule();
    });
    changed.observe(surface?.panel ?? shell ?? document.body, { childList: true, subtree: true });
    const resize = () => { setConstrained(undefined); schedule(); };
    window.addEventListener("resize", resize);
    if (surface) document.addEventListener("focusin", schedule);
    node.addEventListener("scroll", schedule);
    window.visualViewport?.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("scroll", schedule);
    document.addEventListener("animationend", schedule, true);
    schedule();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      resized.disconnect();
      changed.disconnect();
      window.removeEventListener("resize", resize);
      if (surface) document.removeEventListener("focusin", schedule);
      node.removeEventListener("scroll", schedule);
      surface?.panel?.style.removeProperty("--toast-body-reserve");
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
      document.removeEventListener("animationend", schedule, true);
      painted.current.clear();
    };
  }, [host, surface, expanded, hasItems, renderedCount, renderIds, placementKey]);

  function canAct(item: ToastItem) {
    return fence.current.epoch === item.origin.epoch && !item.leaving && !spentActions.current.has(item.id) &&
      (item.origin.surfaces[0] ?? null) === (currentDialogSurface()?.id ?? null) &&
      (item.origin.route === fence.current.route || item.dedupeKey === "session-idle-warning");
  }

  const context = useMemo(() => ({ bind }), [bind]);
  return <ToastContext.Provider value={context}>
    {children}
    {host && createPortal(<>
      <span ref={politeLive} className="sr-only" role="status" aria-live="polite" />
      <span ref={urgentLive} className="sr-only" role="alert" aria-live="assertive" />
      {hasItems ? <div ref={region} className="ds-toast-region" data-testid="toast-region" data-expanded={expanded || undefined}
        role="region" aria-label="اعلان‌ها" tabIndex={expanded ? 0 : undefined}>
        {waiting || expanded ? <button type="button" className="ds-toast-queued" aria-expanded={expanded}
          data-testid="toast-queued" onClick={() => setExpanded(open => !open)}>
          {expanded ? "نمایش اعلان‌های کمتر" : `نمایش ${waiting} اعلان دیگر`}
        </button> : null}
        {rendered.map(item => <ToastCard key={item.id} item={item}
          canAct={!item.leaving && (item.origin.surfaces[0] ?? null) === (surface?.id ?? null)} dismiss={dismiss}
          pause={value => { if (value) paused.current.add(item.id); else paused.current.delete(item.id); }}
          run={event => {
            if (!canAct(item)) { event?.preventDefault(); return; }
            spentActions.current.add(item.id);
            item.action?.run();
            dismiss(item.id);
          }} />)}
      </div> : null}
    </>, host)}
  </ToastContext.Provider>;
}

function ToastCard({ item, canAct, dismiss, pause, run }: {
  item: ToastItem; canAct: boolean; dismiss: (id: number) => void; pause: (value: boolean) => void;
  run: (event?: React.MouseEvent) => void;
}) {
  const previousFocus = useRef<HTMLElement | null>(null);
  function restore(card: HTMLElement) {
    if (!card.contains(document.activeElement)) return;
    const before = previousFocus.current;
    const dialog = card.closest<HTMLElement>('[role="dialog"]');
    const undoInput = item.timedUndo ? document.querySelector<HTMLElement>("[data-toast-focus]") : null;
    if (undoInput?.isConnected && !undoInput.closest("[inert]")) {
      undoInput.focus({ preventScroll: true });
      return;
    }
    const fallback = dialog ?? document.querySelector<HTMLElement>('[data-testid="page-frame"]');
    if (before?.isConnected && !before.closest("[inert]") && (!dialog || dialog.contains(before))) before.focus({ preventScroll: true });
    else fallback?.focus({ preventScroll: true });
  }

  return <div data-testid="toast-item" data-toast-id={item.id} data-toast-tone={item.tone}
    className={`ds-toast ds-toast-${TONE[item.tone]}${item.timedUndo ? " ds-toast-undo" : ""}${item.leaving ? " ds-toast-leaving" : ""}`}
    onPointerEnter={event => { if (event.pointerType === "mouse") pause(true); }}
    onPointerLeave={event => { if (!event.currentTarget.contains(document.activeElement)) pause(false); }}
    onFocus={event => {
      if (event.relatedTarget instanceof HTMLElement && !event.currentTarget.contains(event.relatedTarget)) previousFocus.current = event.relatedTarget;
      pause(true);
    }}
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.matches(":hover")) pause(false);
    }}>
    <Icon name={ICON[item.tone]} size="sm" className="ds-toast-icon" />
    <span className="min-w-0 flex-1 break-words" data-toast-message>
      {item.href && canAct ? <a href={item.href} className="underline-offset-2 hover:underline" data-testid="toast-link" onClick={run}>{item.message}</a> : item.message}
    </span>
    {item.action && canAct ? <button type="button" className={`ds-btn ds-btn-sm ${item.timedUndo ? "ds-toast-undo-action" : "ds-btn-subtle"}`}
      onClick={event => { restore(event.currentTarget.closest(".ds-toast") as HTMLElement); run(); }}>
      {item.timedUndo ? <Icon name="refresh" size="sm" /> : null}{item.action.label}
    </button> : null}
    <button type="button" className="ds-toast-close" aria-label="بستن اعلان" disabled={item.leaving}
      onClick={event => { restore(event.currentTarget.closest(".ds-toast") as HTMLElement); dismiss(item.id); }}>
      <Icon name="close" size="sm" />
    </button>
    {item.total && item.remaining !== undefined ? <span className="ds-toast-progress" aria-hidden="true"
      data-testid="toast-progress" data-duration-ms={item.total} data-remaining-ms={Math.ceil(item.remaining)}
      style={{ transform: `scaleX(${1 - item.remaining / item.total})` }} /> : null}
  </div>;
}

const noop = () => {};
const EMPTY: ToastApi = {
  notify: noop, resolve: noop, failure: noop, success: noop, failureAfterClose: noop, setScope: noop, setRoute: noop,
  capture: () => EMPTY, isOriginOpen: () => true,
};

export function useToast(): ToastApi {
  const context = useContext(ToastContext);
  const surface = useContext(DialogOrigin);
  return useMemo(() => context?.bind(surface) ?? EMPTY, [context, surface]);
}
