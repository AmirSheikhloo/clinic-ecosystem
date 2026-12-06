"use client";

import { useEffect } from "react";

type WorkspaceKey = "dashboard" | "appointment-list";
type Location = {
  appointmentId: string;
  owner: string;
  href: string;
  destination: string;
  scrollTop: number;
  expires: number;
};
type Snapshot<T> = { location: Location; state: T };
const eventName = "clinic-workspace-departure";
const snapshots = new Map<WorkspaceKey, Snapshot<unknown>>();
let origin: Location | undefined;
let returning: Location | undefined;

export function rememberWorkspace(accountId: string | undefined, destination: string, appointmentId: string) {
  if (!accountId || !["/appointments", "/dashboard"].includes(window.location.pathname)) return;
  const { pathname, search, hash } = window.location;
  snapshots.clear();
  returning = undefined;
  origin = {
    appointmentId, owner: accountId, href: pathname + search + hash, destination,
    scrollTop: window.scrollY, expires: Date.now() + 15 * 60_000,
  };
  const departure = origin;
  window.dispatchEvent(new CustomEvent(eventName, { detail: departure }));
  window.setTimeout(() => {
    if (origin !== departure) return;
    origin = undefined;
    returning = undefined;
    snapshots.clear();
  }, 15 * 60_000);
}

export function workspaceReturnHref(accountId: string | undefined): string | null {
  if (typeof window === "undefined" || !origin || origin.owner !== accountId || origin.expires <= Date.now()) return null;
  return window.location.pathname + window.location.search === origin.destination ? origin.href : null;
}

export function startWorkspaceReturn(accountId: string | undefined) {
  if (workspaceReturnHref(accountId)) returning = origin;
}

export function readWorkspaceReturn<T>(key: WorkspaceKey, accountId: string | undefined): Snapshot<T> | undefined {
  if (!returning || returning.owner !== accountId || returning.expires <= Date.now()) return undefined;
  const snapshot = snapshots.get(key);
  return snapshot?.location === returning ? snapshot as Snapshot<T> : undefined;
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
