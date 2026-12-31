"use client";

import Link from "next/link";
import type { NavItem } from "@/lib/permissions";
import { Breadcrumbs } from "@/components/ui/Breadcrumbs";
import { Button } from "@/components/ui/Button";
import { breadcrumbsFor } from "@/lib/breadcrumbs";
import { LiveTehranClock } from "./LiveTehranClock";
import { TopBarAccount } from "./TopBarAccount";

/**
 * Header: breadcrumbs + live Jalali/Tehran clock + account (no global search/theme/logout).
 */
export function TopBar({ pathname, onOpenNav, deskItems }: { deskItems?: NavItem[]; pathname: string; onOpenNav: () => void }) {
  return (
    <header className="ds-topbar" data-testid="app-topbar">
      {deskItems && (
        <nav className="visit-nav" aria-label="ناوبری اصلی">
          <Link href="/dashboard" className="visit-brand" dir="ltr">
            <svg width="27" height="27" viewBox="0 0 28 28" aria-hidden="true">
              <rect width="28" height="28" rx="8" fill="currentColor" />
              <path d="M14 5Q15 13 23 14Q15 15 14 23Q13 15 5 14Q13 13 14 5Z" fill="none" stroke="white" strokeWidth="1.7" />
            </svg>
            AstraMed
          </Link>
          {["/dashboard", "/desk", "/appointments", "/patients", "/finance"].map(href => {
            const item = deskItems.find(i => i.href === href);
            return item && <Link key={href} href={href} aria-current={pathname === href ? "page" : undefined}>
              {href === "/appointments" ? "نوبت‌ها" : item.label}
            </Link>;
          })}
        </nav>
      )}
      <Button
        variant="ghost"
        icon="menu"
        className="ds-topbar-menu"
        aria-label="باز کردن منو"
        onClick={onOpenNav}
        data-testid="mobile-nav-open"
      />
      <div className="ds-topbar-lead">
        <Breadcrumbs items={breadcrumbsFor(pathname)} />
      </div>
      <div className="ds-topbar-search">
        <LiveTehranClock />
      </div>
      <TopBarAccount />
    </header>
  );
}
