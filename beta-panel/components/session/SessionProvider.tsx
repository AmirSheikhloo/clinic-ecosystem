"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/feedback/Toast";
import { apiJson, SESSION_EXPIRED_EVENT } from "@/lib/api";
import { renewStaffSession, STAFF_SESSION_CHANNEL } from "@/lib/client";
import { clearQueryCache } from "@/lib/query-cache";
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
  idle_expires_at_utc?: string | null;
  absolute_expires_at_utc?: string | null;
  first_name: string;
  last_name: string;
  /** Optional descriptive job title — never an authorization source. */
  job_title?: string | null;
  permissions: string[];
  governance_roles: string[];
  dashboard_scope_revision?: string | null;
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
  const setToastScope = toast.setScope;
  const account = query.data;
  const toastScope = account?.is_active ? JSON.stringify([account.account_id, account.tenant_id,
    [...account.permissions].sort(), [...account.governance_roles].sort(), account.dashboard_scope_revision]) : null;
  useLayoutEffect(() => setToastScope(toastScope), [toastScope, setToastScope]);
  useLayoutEffect(() => () => setToastScope("public"), [setToastScope]);

  useEffect(() => {
    const onExpired = (event: Event) => {
      setToastScope(null);
      const reason = event instanceof CustomEvent ? event.detail : "";
      const value = ["idle_expired", "absolute_expired", "session_revoked"].includes(reason) ? reason : "1";
      router.replace(`/login?expired=${value}`);
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(STAFF_SESSION_CHANNEL) : null;
    if (channel) {
      channel.onmessage = ({ data }) => {
        if (data !== "session-changed") return;
        setToastScope(null);
        clearQueryCache();
        router.replace("/login");
      };
    }
    return () => {
      window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
      channel?.close();
    };
  }, [router, setToastScope]);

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

  const accessExpiry = query.data?.access_expires_at_utc;
  const reportedIdleExpiry = query.data?.idle_expires_at_utc;
  const absoluteExpiry = query.data?.absolute_expires_at_utc;
  const [activityExpiry, setActivityExpiry] = useState<{
    idle_expires_at_utc: string; absolute_expires_at_utc: string;
  } | null>(null);
  const idleExpiry = activityExpiry && reportedIdleExpiry &&
    activityExpiry.absolute_expires_at_utc === absoluteExpiry &&
    Date.parse(activityExpiry.idle_expires_at_utc) > Date.parse(reportedIdleExpiry)
    ? activityExpiry.idle_expires_at_utc : reportedIdleExpiry;
  const lastActivity = useRef(0);

  const markActivity = useCallback(async (force = false) => {
    if (document.visibilityState !== "visible") return;
    if (!force && Date.now() - lastActivity.current < 45_000) return;
    lastActivity.current = Date.now();
    const result = await apiJson<{ idle_expires_at_utc: string; absolute_expires_at_utc: string }>(
      "/api/auth/session/activity", { method: "POST" },
    );
    if (result.ok) setActivityExpiry(result.data);
    else lastActivity.current = 0;
  }, []);

  useEffect(() => {
    if (!idleExpiry) return;
    const activity = (event: Event) => {
      if (event.isTrusted) void markActivity();
    };
    document.addEventListener("pointerdown", activity, { passive: true });
    document.addEventListener("keydown", activity);
    return () => {
      document.removeEventListener("pointerdown", activity);
      document.removeEventListener("keydown", activity);
    };
  }, [idleExpiry, markActivity]);

  useEffect(() => {
    if (!accessExpiry || !absoluteExpiry) return;
    let active = true;
    const renew = async () => {
      if (!active || document.visibilityState !== "visible") return;
      try {
        const response = await renewStaffSession();
        if (!active) return;
        if (response.ok) reload();
        if (response.status === 401) {
          const data = await response.json().catch(() => ({}));
          window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT, { detail: data.error }));
        }
      } catch {
        // A later foreground read can recover. Never replay a mutation or a refresh automatically.
      }
    };
    const timer = window.setTimeout(renew, Math.max(0, Date.parse(accessExpiry) - Date.now() - 40_000));
    const onVisible = () => {
      if (Date.parse(accessExpiry) - Date.now() <= 40_000) void renew();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [accessExpiry, absoluteExpiry, reload]);

  const deadline = idleExpiry && absoluteExpiry && Date.parse(absoluteExpiry) < Date.parse(idleExpiry)
    ? absoluteExpiry : idleExpiry || accessExpiry;

  useEffect(() => {
    if (warnedFor.current && warnedFor.current !== deadline) toast.resolve("session-idle-warning");
    if (!deadline || warnedFor.current === deadline) return;
    const remaining = Date.parse(deadline) - Date.now();
    if (!(remaining > 0)) return;
    const timer = window.setTimeout(() => {
      warnedFor.current = deadline;
      if (idleExpiry && idleExpiry !== absoluteExpiry) {
        toast.notify("warning", "نشست در آستانه پایان به دلیل عدم فعالیت است.", {
          dedupeKey: "session-idle-warning", pageOrigin: true, action: { label: "ادامه کار", run: () => void markActivity(true) },
        });
      } else {
        toast.notify("warning", "زمان ورود رو به پایان است. تغییرات باز را ذخیره کنید.");
      }
    }, Math.max(0, remaining - EXPIRY_WARNING_MS));
    return () => window.clearTimeout(timer);
  }, [absoluteExpiry, deadline, idleExpiry, markActivity, toast]);

  useEffect(() => {
    if (!idleExpiry || !deadline) return;
    // The server decides expiry since another tab may have recorded recent activity.
    const timer = window.setTimeout(reload, Math.max(0, Date.parse(deadline) - Date.now() + 250));
    return () => window.clearTimeout(timer);
  }, [deadline, idleExpiry, reload]);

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
