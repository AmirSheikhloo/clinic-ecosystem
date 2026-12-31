"use client";

import { usePathname } from "next/navigation";
import { Activity, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { Button } from "@/components/ui/Button";
import { usePreferences } from "@/components/feedback/ThemeProvider";
import { useToast } from "@/components/feedback/Toast";
import { SessionProvider, useSession } from "@/components/session/SessionProvider";
import { DeskView } from "@/features/reception/DeskView";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { NAV_ITEMS, P, visibleNav } from "@/lib/permissions";
import { reconcileWorkspaceAccount } from "@/lib/workspace-return";
import { MobileNav } from "./MobileNav";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";

function ShellFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { permissions, reload, status, me } = useSession();
  const { preferences, setPreference } = usePreferences();
  const [navOpen, setNavOpen] = useState(false);
  const collapsed = preferences.sidebar === "collapsed";
  const ready = status === "ready";
  const setToastRoute = useToast().setRoute;
  useLayoutEffect(() => setToastRoute(pathname), [pathname, setToastRoute]);
  useEffect(() => {
    if (ready) reconcileWorkspaceAccount(me?.account_id);
  }, [ready,me?.account_id]);
  const deskActive = pathname === "/desk";
  const deskAllowed = ready && !!me?.is_active && (permissions.has(P.appointmentsSchedule) || permissions.has(P.patientsSearch));
  const deskScope = deskAllowed ? JSON.stringify([me!.tenant_id, me!.account_id, me!.absolute_expires_at_utc, me!.dashboard_scope_revision, [...permissions].sort(), [...me!.governance_roles].sort()]) : null;
  const [visitedDeskScope, setVisitedDeskScope] = useState<string | null>(null);
  if (deskScope !== visitedDeskScope && (deskActive || !deskScope || visitedDeskScope !== null)) {
    setVisitedDeskScope(deskActive ? deskScope : null);
  }
  const items = ready ? visibleNav(permissions) : NAV_ITEMS.filter((item) => item.anyOf.length === 0);

  return (
    <div className="ds-shell" data-desk-active={deskActive}>
      <Sidebar
        items={items}
        pathname={pathname}
        collapsed={collapsed}
        pending={status === "loading"}
        onToggle={() => setPreference("sidebar", collapsed ? "expanded" : "collapsed")}
      />
      <div className="ds-main">
        <TopBar deskItems={deskActive ? items : undefined} pathname={pathname} onOpenNav={() => setNavOpen(true)} />
        <div className="ds-page" data-testid="page-frame" tabIndex={-1}>
          {status === "error" ? <Alert tone="warn" testId="session-recheck"
            action={<Button size="sm" variant="subtle" onClick={reload}>بررسی دوباره</Button>}>
            بررسی دسترسی در حال حاضر ممکن نیست.
          </Alert> : null}
          {deskAllowed && visitedDeskScope === deskScope ? <Activity mode={deskActive ? "visible" : "hidden"} key={deskScope}><div className="ds-page-content"><Suspense fallback={<PageSkeleton />}><DeskView /></Suspense></div></Activity> : null}
          {deskActive && ready && !deskAllowed ? <Alert tone="danger" testId="desk-boot-error">دسترسی به میز پذیرش مجاز نیست.</Alert> : null}
          {!deskActive || !ready ? children : null}
        </div>
      </div>
      <MobileNav open={navOpen} onClose={() => setNavOpen(false)} items={items} pathname={pathname} pending={status === "loading"} />
    </div>
  );
}

/** Persistent authenticated shell: mounted once by the (app) route-group layout. */
export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider>
      <ShellFrame>{children}</ShellFrame>
    </SessionProvider>
  );
}
