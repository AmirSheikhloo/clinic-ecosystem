"use client";

import Link from "next/link";
export function AstraMark(){
  return <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <path d="M16 2C18 11 21 14 30 16C21 18 18 21 16 30C14 21 11 18 2 16C11 14 14 11 16 2Z"
      stroke="currentColor" strokeWidth="2.3" strokeLinejoin="round"/>
    <path d="M16 12v8m-4-4h8" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"/>
  </svg>;
}

export function SidebarBrand({ collapsed = false }: { collapsed?: boolean }) {
  return (
    <Link
      href="/dashboard"
      className="ds-brand"
      aria-label="AstraMed"
      title={collapsed ? "AstraMed" : undefined}
    >
      <span className="ds-brand-mark">
        <AstraMark/>
      </span>
      <span className="ds-brand-text truncate">AstraMed</span>
    </Link>
  );
}
