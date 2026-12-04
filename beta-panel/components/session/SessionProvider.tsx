"use client";

import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/feedback/Toast";
import { SESSION_EXPIRED_EVENT } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";

/** Authorization is re-read periodically and on return to the tab; it is never trusted indefinitely. */
const REVALIDATE_INTERVAL_MS = 5 * 60_000;
const REVALIDATE_AFTER_HIDDEN_MS = 60_000;
const EXPIRY_WARNING_MS = 60_000;

export type Me = {
  account_id: string;
  tenant_id: string;
  login_identifier: string;
  is_active: boolean;
  access_expires_at_utc?: string;
  first_name: string;
  last_name: string;
  /** Optional descriptive job title — never an authorization source. */
  job_title?: string | null;
  permissions: string[];
  governance_roles: string[];
};

type SessionValue = {
  status: "loading" | "ready" | "error";
  me: Me | null;
  permissions: ReadonlySet<string>;
  can: (code: string) => boolean;
  canAny: (codes: readonly string[]) => boolean;
  /** Re-fetch /api/auth/me — use after role/permission mutations that may affect the current user. */
  reload: () => void;
};

const EMPTY: ReadonlySet<string> = new Set();
const SessionContext = createContext<SessionValue>({
  status: "loading",
  me: null,
  permissions: EMPTY,
  can: () => false,
  canAny: () => false,
  reload: () => undefined,
});

export function SessionProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const toast = useToast();
  const warnedFor = useRef<string | null>(null);
  const query = useApiQuery<Me>("/api/auth/me", "نشست معتبر نیست");

  useEffect(() => {
    const onExpired = () => router.replace("/login?expired=1");
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, [router]);

  const reload = query.reload;
  useEffect(() => {
    let lastCheck = Date.now();
    const revalidate = () => {
      lastCheck = Date.now();
      reload();
    };
    const timer = window.setInterval(revalidate, REVALIDATE_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - lastCheck > REVALIDATE_AFTER_HIDDEN_MS) revalidate();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", revalidate);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", revalidate);
    };
  }, [reload]);

  const expiresAt = query.data?.access_expires_at_utc;
  useEffect(() => {
    if (!expiresAt || warnedFor.current === expiresAt) return;
    const remaining = Date.parse(expiresAt) - Date.now();
    if (!(remaining > 0)) return;
    const timer = window.setTimeout(() => {
      warnedFor.current = expiresAt;
      toast.notify("warning", "زمان ورود رو به پایان است. تغییرات باز را ذخیره کنید.");
    }, Math.max(0, remaining - EXPIRY_WARNING_MS));
    return () => window.clearTimeout(timer);
  }, [expiresAt, toast]);

  const value = useMemo<SessionValue>(() => {
    const permissions = new Set(query.data?.permissions ?? []);
    return {
      status: query.loading ? "loading" : query.data ? "ready" : "error",
      me: query.data,
      permissions,
      can: (code) => permissions.has(code),
      canAny: (codes) => codes.some((code) => permissions.has(code)),
      reload,
    };
  }, [query.data, query.loading, reload]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  return useContext(SessionContext);
}
