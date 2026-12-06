"use client";

import type { NavItem } from "@/lib/permissions";
import { Icon } from "@/components/ui/Icon";
import { LogoutButton } from "./LogoutButton";
import { NavList } from "./NavList";
import { SidebarBrand } from "./SidebarBrand";

type Props = {
  items: NavItem[];
  pathname: string;
  collapsed: boolean;
  pending?: boolean;
  onToggle: () => void;
};

export function Sidebar({ items, pathname, collapsed, pending = false, onToggle }: Props) {
  return (
    <aside className="ds-sidebar" data-collapsed={collapsed} data-testid="app-sidebar">
      <div className="ds-sidebar-inner">
        <div className="ds-sidebar-head">
          <SidebarBrand collapsed={collapsed} />
          <button
            type="button"
            className="ds-sidebar-toggle"
            aria-expanded={!collapsed}
            aria-label={collapsed ? "گسترش نوار کناری" : "جمع‌کردن نوار کناری"}
            data-testid="sidebar-toggle"
            onClick={onToggle}
          >
            <Icon name={collapsed ? "sidebarExpand" : "sidebarCollapse"} />
          </button>
        </div>
        <NavList items={items} pathname={pathname} collapsed={collapsed} pending={pending} />
        <div className="ds-sidebar-foot space-y-2">
          {collapsed ? (
            <Icon name="info" size="sm" />
          ) : (
            <span
              className="block text-[11px] font-medium"
              style={{ color: "color-mix(in srgb, var(--ds-sidebar-text) 88%, transparent)" }}
              data-testid="synthetic-env-marker"
            >
              محیط مصنوعی — داده آزمایشی
            </span>
          )}
          <LogoutButton collapsed={collapsed} />
        </div>
      </div>
    </aside>
  );
}
