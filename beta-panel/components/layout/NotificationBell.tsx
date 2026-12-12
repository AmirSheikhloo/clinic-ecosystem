"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/ui/Icon";
import { useSession } from "@/components/session/SessionProvider";
import { onlineBookingDashboardHref } from "@/features/dashboard/dash-hash";
import { apiJson } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";

type NotificationItem = {
  id: string;
  notification_kind?: string;
  notification_type?: string;
  title: string;
  body: string;
  deep_link?: string | null;
  related_appointment_id?: string | null;
  created_at_utc: string;
  is_read?: boolean;
  read?: boolean;
};

type ListResponse = {
  items: NotificationItem[];
  unread_count?: number;
  total?: number;
};

function itemIsRead(item: NotificationItem): boolean {
  if (typeof item.is_read === "boolean") return item.is_read;
  if (typeof item.read === "boolean") return item.read;
  return false;
}

function itemKind(item: NotificationItem): string {
  return (item.notification_kind || item.notification_type || "").toUpperCase();
}

function itemDeepLink(item: NotificationItem): string | null {
  // Online booking review belongs on the dashboard online filter (with optional open=).
  if (itemKind(item).includes("ONLINE") || item.title.includes("آنلاین")) {
    return onlineBookingDashboardHref(item.related_appointment_id);
  }
  if (item.deep_link && item.deep_link.startsWith("/")) return item.deep_link;
  if (item.related_appointment_id) {
    return `/appointments?view=list&open=${encodeURIComponent(item.related_appointment_id)}`;
  }
  return null;
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Restrained top-bar notification center. Reading ≠ booking review. */
export function NotificationBell() {
  const router = useRouter();
  const { status } = useSession();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [tick, setTick] = useState(0);
  const query = useApiQuery<ListResponse>(
    status === "ready" ? "/api/v1/notifications?limit=30" : null,
    "بارگذاری اعلان‌ها ناموفق بود",
    tick,
    { cacheMs: 15_000 },
  );
  const items = query.data?.items ?? [];
  const unread =
    query.data?.unread_count ??
    items.reduce((count, item) => count + (itemIsRead(item) ? 0 : 1), 0);

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    const first = panel?.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();

    function onDoc(ev: MouseEvent) {
      if (!rootRef.current?.contains(ev.target as Node)) setOpen(false);
    }
    function onKey(ev: KeyboardEvent) {
      if (ev.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (ev.key !== "Tab" || !panel) return;
      const nodes = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (n) => !n.hasAttribute("disabled") && n.offsetParent !== null,
      );
      if (nodes.length === 0) return;
      const firstNode = nodes[0];
      const lastNode = nodes[nodes.length - 1];
      if (ev.shiftKey && document.activeElement === firstNode) {
        ev.preventDefault();
        lastNode.focus();
      } else if (!ev.shiftKey && document.activeElement === lastNode) {
        ev.preventDefault();
        firstNode.focus();
      }
    }
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function markRead(id: string) {
    const result = await apiJson(`/api/v1/notifications/${id}/read`, {
      method: "POST",
      fallbackMessage: "خواندن اعلان ناموفق بود",
    });
    if (result.ok) setTick((v) => v + 1);
  }

  return (
    <div className="ds-notify" ref={rootRef} data-testid="notification-bell">
      <button
        ref={triggerRef}
        type="button"
        className="ds-notify-trigger"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={unread ? `اعلان‌ها، ${unread} خوانده‌نشده` : "اعلان‌ها"}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="bell" />
        {unread > 0 ? (
          <span className="ds-notify-badge" aria-hidden="true">
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
      </button>
      {open ? (
        <div
          id={panelId}
          ref={panelRef}
          className="ds-notify-panel"
          role="dialog"
          aria-modal="true"
          aria-label="مرکز اعلان‌ها"
        >
          {query.loading && !query.data ? <p className="ds-hint p-3">در حال بارگذاری…</p> : null}
          {query.error ? <p className="ds-hint p-3 text-[var(--ds-danger)]">{query.error.message}</p> : null}
          {!query.loading && items.length === 0 ? (
            <p className="ds-hint p-3" data-testid="notifications-empty">
              اعلان جدیدی نیست
            </p>
          ) : null}
          <ul className="ds-notify-list">
            {items.map((item) => {
              const read = itemIsRead(item);
              const href = itemDeepLink(item);
              return (
                <li
                  key={item.id}
                  className={read ? "is-read" : "is-unread"}
                  data-testid="notification-item"
                >
                  <button
                    type="button"
                    className="ds-notify-item"
                    onClick={() => {
                      if (!read) void markRead(item.id);
                      if (href?.startsWith("/dashboard#") && window.location.pathname === "/dashboard") {
                        // Native fragment navigation emits hashchange and creates a Back entry.
                        window.location.hash = href.slice("/dashboard".length);
                      } else if (href) {
                        router.push(href);
                      }
                      setOpen(false);
                    }}
                  >
                    <span className="font-medium">{item.title}</span>
                    <span className="block text-xs text-[var(--ds-text-muted)]">{item.body}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
