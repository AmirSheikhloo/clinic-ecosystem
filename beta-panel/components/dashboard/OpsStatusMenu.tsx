"use client";

import { useEffect, useId, useRef, useState } from "react";
import { OperationalStatusBadge } from "@/components/dashboard/OperationalStatusBadge";
import { apiJson } from "@/lib/api";

type Props = {
  appointmentId: string;
  aggregateVersion: number;
  status: string;
  needsStatus?: boolean;
  canEdit?: boolean;
  onChanged?: () => void;
};

type Outcome = "complete" | "cancel" | "no-show";

const ACTIONS: { outcome: Outcome; label: string; statusMatch: string }[] = [
  { outcome: "complete", label: "انجام‌شده", statusMatch: "COMPLETED" },
  { outcome: "cancel", label: "لغو نوبت", statusMatch: "CANCELLED" },
  { outcome: "no-show", label: "انجام‌نشده", statusMatch: "NO_SHOW" },
];

/** Receptionist operational outcome menu — no presence-tracking semantics. */
export function OpsStatusMenu({
  appointmentId,
  aggregateVersion,
  status,
  needsStatus,
  canEdit,
  onChanged,
}: Props) {
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    function onDoc(ev: MouseEvent) {
      if (!rootRef.current?.contains(ev.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  async function apply(outcome: Outcome) {
    setBusy(true);
    setError(null);
    const result = await apiJson(`/api/v1/appointments/${appointmentId}/${outcome}`, {
      method: "POST",
      version: aggregateVersion,
      body: outcome === "cancel" ? { reason: "RECEPTION_DASHBOARD" } : undefined,
      idempotencyKey: `dash-ops-${appointmentId}-${aggregateVersion}-${outcome}`,
      fallbackMessage: "ثبت وضعیت ناموفق بود",
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.message || "ثبت وضعیت ناموفق بود");
      return;
    }
    setOpen(false);
    onChanged?.();
  }

  const badge = (
    <OperationalStatusBadge status={status} needsStatus={needsStatus} appointmentId={appointmentId} />
  );

  if (!canEdit) return badge;

  return (
    <div className="ds-ops-menu" ref={rootRef} data-testid="ops-status-menu">
      <button
        type="button"
        className="ds-ops-menu-trigger"
        aria-expanded={open}
        aria-controls={panelId}
        data-testid="ops-status-trigger"
        onClick={() => setOpen((v) => !v)}
      >
        {badge}
      </button>
      {open ? (
        <div id={panelId} className="ds-ops-menu-panel" role="menu" aria-label="عملیات پذیرش">
          {ACTIONS.map((item) => (
            <button
              key={item.outcome}
              type="button"
              role="menuitem"
              className="ds-ops-menu-item"
              disabled={busy || status === item.statusMatch}
              data-testid={`ops-action-${item.outcome}`}
              onClick={() => void apply(item.outcome)}
            >
              {item.label}
            </button>
          ))}
          {error ? <p className="px-2 py-1 text-xs text-[var(--ds-danger)]">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
