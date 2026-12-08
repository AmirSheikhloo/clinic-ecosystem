"use client";

import { useEffect } from "react";

type WorkspaceKey = "dashboard" | "appointment-list" | "appointment-calendar";
type DrawerContext =
  | { kind: "appointment"; notes: boolean; patientId?: string; focusCorrection?: boolean }
  | { kind: "finance"; patientId: string; invoiceId?: string; lineId?: string };
type SavedDrawer = DrawerContext & { scrollTop: number };
type Location = {
  entry: string;
  appointmentId: string;
  owner: string;
  href: string;
  related: Set<string>;
  patientId?: string;
  scrollTop: number;
  expires: number;
  drawer?: SavedDrawer;
};
type Snapshot<T> = { location: Location; state: T };
const eventName = "clinic-workspace-departure";
const returnEventName = "clinic-workspace-return";
const entryKey = "clinicWorkspaceEntry";
const EXPIRY_MS = 15 * 60_000;
const SOFT_RETURN_MS = 10_000;
const MAX_RELATED_ROUTES = 6;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const snapshots = new Map<WorkspaceKey, Snapshot<unknown>>();
let origin: Location | undefined;
let returning: Location | undefined;
let softReturnUntil = 0;
let restoredDrawer: Location | undefined;
let listeningForBack = false;

function currentHref() { return window.location.pathname + window.location.search + window.location.hash; }

function returningLocation() {
  if (typeof window === "undefined") return undefined;
  // A soft navigation can mount the source before Next commits its browser URL.
  if (returning && (returning.href === currentHref() || Date.now() < softReturnUntil)) return returning;
  // The router can mount the source before its popstate notification reaches us.
  if (origin && window.history.state?.[entryKey] === origin.entry && currentHref() === origin.href) return origin;
  return undefined;
}

export function subscribeWorkspaceReturn(listener: () => void) {
  window.addEventListener(returnEventName, listener);
  return () => window.removeEventListener(returnEventName, listener);
}

function parseRelated(href: string): URL | undefined {
  try {
    const parsed = new URL(href, window.location.origin);
    if (parsed.origin !== window.location.origin || parsed.username || parsed.password || parsed.hash) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function resetWorkspace() {
  origin = undefined;
  returning = undefined;
  softReturnUntil = 0;
  restoredDrawer = undefined;
  snapshots.clear();
}

export function reconcileWorkspaceAccount(accountId: string | undefined) {
  if (origin && (accountId !== origin.owner || origin.expires <= Date.now())) resetWorkspace();
}

export function rememberWorkspace(accountId: string | undefined, destination: string, appointmentId: string,
  drawer?: DrawerContext, trigger?: HTMLElement) {
  if (!accountId || !uuid.test(appointmentId) || !["/appointments", "/dashboard"].includes(window.location.pathname)) return;
  const related = parseRelated(destination);
  if (!related) return;
  const patientMatch = related.pathname.match(/^\/patients\/([^/]+)$/)?.[1];
  const financePatient = related.searchParams.get("patient");
  const allowable = (
    related.pathname === "/finance" && uuid.test(related.searchParams.get("invoice") ?? "") ||
    related.pathname === "/finance" && !!drawer?.patientId && financePatient === drawer.patientId &&
      uuid.test(related.searchParams.get("package") ?? "") ||
    related.pathname === `/appointments/notes/${appointmentId}` ||
    related.pathname === `/appointments/correction/${appointmentId}` ||
    related.pathname === `/finance/reconstruct/${appointmentId}` ||
    Boolean(patientMatch && uuid.test(patientMatch))
  );
  if (!allowable || (drawer?.patientId && patientMatch && patientMatch!==drawer.patientId)) return;
  if (related.pathname.startsWith("/finance/reconstruct/") && (!drawer?.patientId || financePatient !== drawer.patientId)) return;
  resetWorkspace();
  const dialogBody = trigger?.closest('[role="dialog"]')?.querySelector(".ds-dialog-body");
  const source = new URL(window.location.href);
  if (drawer && source.pathname === "/appointments") source.searchParams.delete("open");
  const href = source.pathname + source.search + source.hash;
  origin = {
    entry: crypto.randomUUID(), appointmentId, owner: accountId, href,
    related: new Set([related.pathname + related.search]),
    patientId: drawer?.patientId ?? patientMatch,
    scrollTop: window.scrollY, expires: Date.now() + EXPIRY_MS,
    drawer: drawer ? { ...drawer, scrollTop: dialogBody?.scrollTop ?? 0 } : undefined,
  };
  window.history.replaceState({ ...window.history.state, [entryKey]: origin.entry }, "", href);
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
    if (origin === departure) resetWorkspace();
  }, EXPIRY_MS);
}

export function continueWorkspace(accountId: string | undefined, patientId: string, destination: string, invoiceId?: string) {
  if (!origin || !workspaceReturnHref(accountId) || patientId !== origin.patientId || !uuid.test(patientId)) return;
  const related = parseRelated(destination);
  if (!related || origin.related.size >= MAX_RELATED_ROUTES) return;
  const patientPath = `/patients/${patientId}`;
  const samePatientRoute = (related.pathname === "/finance" || related.pathname === "/appointments")
    && related.searchParams.get("patient") === patientId;
  const sameInvoice = related.pathname === "/finance" && invoiceId && uuid.test(invoiceId)
    && related.searchParams.get("invoice") === invoiceId;
  if (related.pathname === patientPath || samePatientRoute || sameInvoice) {
    origin.related.add(related.pathname + related.search);
  }
}

export function readWorkspaceDrawer(accountId: string | undefined, sourcePath: "/appointments" | "/dashboard") {
  const saved = returningLocation();
  if (!saved?.drawer || restoredDrawer === saved || saved.owner !== accountId ||
      saved.expires <= Date.now() || saved.href.split(/[?#]/, 1)[0] !== sourcePath) return undefined;
  return saved as Location & { drawer: SavedDrawer };
}

export function finishWorkspaceDrawerReturn(entry: string) {
  const current = returningLocation();
  if (current?.entry === entry) restoredDrawer = current;
}

export function focusWorkspaceRow(appointmentId: string, drawer?: DrawerContext) {
  const row = document.querySelector(`[data-row-key="${CSS.escape(appointmentId)}"]`);
  const subsection = drawer?.kind === "finance"
    ? '[data-testid="dashboard-open-finance"], [data-testid="list-open-finance"]'
    : drawer?.kind === "appointment" && drawer.notes ? '[data-testid="appointment-note-marker"]' : null;
  ((subsection ? row?.querySelector<HTMLButtonElement>(subsection) : null)
    ?? row?.querySelector<HTMLButtonElement>('[data-testid="appointment-open"], [data-testid="dashboard-open-appointment"]')
    ?? document.querySelector<HTMLButtonElement>(`[data-calendar-appointment="${CSS.escape(appointmentId)}"]`))
    ?.focus({ preventScroll: true });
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
  if (currentHref() === origin.href) return null;
  const here = window.location.pathname + window.location.search;
  if (origin.related.has(here)) return origin.href;
  const patientId = origin.patientId;
  const currentPatient = new URLSearchParams(window.location.search).get("patient");
  if (!patientId || currentPatient !== patientId) return null;
  const params = new URLSearchParams(window.location.search);
  if (params.has("invoice") || params.has("package") || params.has("open")) return null;
  for (const href of origin.related) {
    const url = parseRelated(href);
    if (url?.pathname === window.location.pathname && url.searchParams.get("patient") === patientId) return origin.href;
  }
  return null;
}

export function startWorkspaceReturn(accountId: string | undefined) {
  if (workspaceReturnHref(accountId)) {
    returning = origin;
    softReturnUntil = Date.now() + SOFT_RETURN_MS;
    window.dispatchEvent(new Event(returnEventName));
  }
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
      const locked = document.documentElement.hasAttribute("data-scroll-locked");
      if (!locked) focusWorkspaceRow(restored.location.appointmentId, restored.location.drawer);
      window.scrollTo({ top: restored.location.scrollTop, behavior: "instant" });
      snapshots.delete(key);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [key, accountId, restored, ready]);
}
