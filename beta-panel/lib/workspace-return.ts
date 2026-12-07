"use client";

import { useEffect } from "react";

type WorkspaceKey = "dashboard" | "appointment-list";
type DrawerContext =
  | { kind: "appointment"; notes: boolean }
  | { kind: "finance"; patientId: string; invoiceId?: string; lineId?: string };
type SavedDrawer = DrawerContext & { scrollTop: number };
type Location = {
  entry: string;
  appointmentId: string;
  owner: string;
  href: string;
  destination: string;
  scrollTop: number;
  expires: number;
  drawer?: SavedDrawer;
};
type Snapshot<T> = { location: Location; state: T };
const eventName = "clinic-workspace-departure";
const returnEventName = "clinic-workspace-return";
const entryKey = "clinicWorkspaceEntry";
const snapshots = new Map<WorkspaceKey, Snapshot<unknown>>();
let origin: Location | undefined;
let returning: Location | undefined;
let restoredDrawer: Location | undefined;
let listeningForBack = false;

function currentHref() { return window.location.pathname + window.location.search + window.location.hash; }

function returningLocation() {
  if (typeof window === "undefined") return undefined;
  if (returning) return returning;
  // The router can mount the source before its popstate notification reaches us.
  if (origin && window.history.state?.[entryKey] === origin.entry && currentHref() === origin.href) return origin;
  return undefined;
}

export function subscribeWorkspaceReturn(listener: () => void) {
  window.addEventListener(returnEventName, listener);
  return () => window.removeEventListener(returnEventName, listener);
}

export function rememberWorkspace(accountId: string | undefined, destination: string, appointmentId: string,
  drawer?: DrawerContext, trigger?: HTMLElement) {
  if (!accountId || !["/appointments", "/dashboard"].includes(window.location.pathname)) return;
  const related = new URL(destination, window.location.origin);
  if (related.origin !== window.location.origin ||
    !(related.pathname === "/finance" || /^\/(?:patients|appointments\/(?:notes|correction)|finance\/reconstruct)\/[0-9a-f-]+$/i.test(related.pathname))) return;
  snapshots.clear();
  returning = undefined;
  const dialogBody = trigger?.closest('[role="dialog"]')?.querySelector(".ds-dialog-body");
  origin = {
    entry: crypto.randomUUID(),
    appointmentId, owner: accountId, href: currentHref(), destination: related.pathname + related.search,
    scrollTop: window.scrollY, expires: Date.now() + 15 * 60_000,
    drawer: drawer ? { ...drawer, scrollTop: dialogBody?.scrollTop ?? 0 } : undefined,
  };
  window.history.replaceState({ ...window.history.state, [entryKey]: origin.entry }, "");
  if (!listeningForBack) {
    listeningForBack = true;
    window.addEventListener("popstate", () => {
      if (origin?.href === currentHref() && origin.expires > Date.now() && restoredDrawer !== origin) {
        returning = origin;
        window.dispatchEvent(new Event(returnEventName));
      }
    }, { capture: true });
  }
  const departure = origin;
  window.dispatchEvent(new CustomEvent(eventName, { detail: departure }));
  window.setTimeout(() => {
    if (origin !== departure) return;
    origin = undefined;
    returning = undefined;
    restoredDrawer = undefined;
    snapshots.clear();
  }, 15 * 60_000);
}

export function readWorkspaceDrawer(accountId: string | undefined, sourcePath: "/appointments" | "/dashboard") {
  const saved = returningLocation();
  if (!saved?.drawer || restoredDrawer === saved || saved.owner !== accountId ||
      saved.expires <= Date.now() || saved.href.split(/[?#]/, 1)[0] !== sourcePath) return undefined;
  return saved as Location & { drawer: SavedDrawer };
}

export function finishWorkspaceDrawerReturn() {
  restoredDrawer = returningLocation();
}

export function focusWorkspaceRow(appointmentId: string, finance: boolean) {
  const row = document.querySelector(`[data-row-key="${CSS.escape(appointmentId)}"]`);
  const selector = finance ? '[data-testid="dashboard-open-finance"], [data-testid="list-open-finance"]' :
    '[data-testid="appointment-note-marker"], [data-testid="appointment-open"], [data-testid="dashboard-open-appointment"]';
  row?.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true });
}

export function restoreDrawerScroll(testId: string, scrollTop: number | undefined) {
  if (!scrollTop) return;
  const frame = requestAnimationFrame(() => {
    const body = document.querySelector<HTMLElement>(`[data-testid="${testId}"] .ds-dialog-body`);
    body?.scrollTo({ top: scrollTop, behavior: "instant" });
  });
  return () => cancelAnimationFrame(frame);
}

export function workspaceReturnHref(accountId: string | undefined): string | null {
  if (typeof window === "undefined" || !origin || origin.owner !== accountId || origin.expires <= Date.now()) return null;
  return window.location.pathname + window.location.search === origin.destination ? origin.href : null;
}

export function startWorkspaceReturn(accountId: string | undefined) {
  if (workspaceReturnHref(accountId)) returning = origin;
}

export function readWorkspaceReturn<T>(key: WorkspaceKey, accountId: string | undefined): Snapshot<T> | undefined {
  const current = returningLocation();
  if (!current || current.owner !== accountId || current.expires <= Date.now()) return undefined;
  const snapshot = snapshots.get(key);
  return snapshot?.location === current ? snapshot as Snapshot<T> : undefined;
}

export function useWorkspaceReturn<T>(
  key: WorkspaceKey, accountId: string | undefined, state: T, restored: Snapshot<T> | undefined, ready: boolean,
) {
  useEffect(() => {
    function capture(event: Event) {
      const location = (event as CustomEvent<Location>).detail;
      if (location.owner === accountId) snapshots.set(key, { location, state });
    }
    window.addEventListener(eventName, capture);
    return () => window.removeEventListener(eventName, capture);
  }, [key, accountId, state]);

  useEffect(() => {
    if (!ready || !restored || snapshots.get(key) !== restored || restored.location.owner !== accountId) return;
    const frame = window.requestAnimationFrame(() => {
      const row = document.querySelector(`[data-row-key="${CSS.escape(restored.location.appointmentId)}"]`);
      const control = row?.querySelector<HTMLButtonElement>(
        '[data-testid="dashboard-open-finance"], [data-testid="list-open-finance"], [data-testid="appointment-open"]',
      );
      const locked = document.documentElement.hasAttribute("data-scroll-locked");
      if (!locked) control?.focus({ preventScroll: true });
      window.scrollTo({ top: restored.location.scrollTop, behavior: "instant" });
      snapshots.delete(key);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [key, accountId, restored, ready]);
}
