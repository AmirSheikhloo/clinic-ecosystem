"use client";

import Link from "next/link";
import { Icon } from "@/components/ui/Icon";

export function SidebarBrand({ collapsed = false }: { collapsed?: boolean }) {
  return (
    <Link
      href="/dashboard"
      className="ds-brand"
      aria-label="کلینیک اکوسیستم"
      title={collapsed ? "کلینیک اکوسیستم" : undefined}
    >
      <span className="ds-brand-mark">
        <Icon name="stethoscope" />
      </span>
      <span className="ds-brand-text truncate">کلینیک اکوسیستم</span>
    </Link>
  );
}
