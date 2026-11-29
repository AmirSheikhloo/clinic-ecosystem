"use client";

import { useId, useRef, useState } from "react";
import { OperationalStatusBadge } from "@/components/dashboard/OperationalStatusBadge";
import { Icon } from "@/components/ui/Icon";
import { Popover } from "@/components/ui/Popover";
import { apiJson } from "@/lib/api";

type Props = {
  appointmentId: string;
  aggregateVersion: number;
  status: string;
  needsStatus?: boolean;
  canEdit?: boolean;
  canCheckIn?: boolean;
  canComplete?: boolean;
  canCancel?: boolean;
  canReschedule?: boolean;
  onChanged?: () => void;
  /** Open appointment detail / reschedule flow for complex outcomes. */
  onOpenDetail?: (mode?: "view" | "reschedule" | "cancel" | "outcome") => void;
};

type ActionId = "check-in" | "complete" | "not-performed" | "cancel" | "reschedule" | "other";

/**
 * Editable operational badge with compact chevron + authorized context menu.
 * "انجام نشد" is NOT automatic NO_SHOW — opens detail for a distinct outcome.
 */
export function OpsStatusMenu({
  appointmentId,
  aggregateVersion,
  status,
  needsStatus,
  canEdit,
  canCheckIn = false,
  canComplete = true,
  canCancel = true,
  canReschedule = true,
  onChanged,
  onOpenDetail,
}: Props) {
  const panelId = useId();
  const triggerWrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);


  const terminal =
    status === "COMPLETED" ||
    status === "CANCELLED" ||
    status === "NO_SHOW" ||
    status === "EXPIRED_HOLD";
  // Terminal outcomes are read-only in the dashboard. Viewing details is a
  // separate capability, available from appointment management.
  const editable = !terminal && (!!canEdit || !!canCheckIn || !!onOpenDetail);

  const badge = (
    <OperationalStatusBadge status={status} needsStatus={needsStatus} appointmentId={appointmentId} interactive={editable} details={terminal && !!onOpenDetail} />
  );

  if (!editable) {
    return (
      <span className="ds-ops-readonly" data-testid="ops-status-readonly">
        {terminal && onOpenDetail ? (
          <button type="button" className="ds-ops-menu-trigger is-editable" data-testid="ops-status-details" aria-label="جزئیات نوبت نهایی‌شده" onClick={() => onOpenDetail("view")}>{badge}</button>
        ) : badge}
      </span>
    );
  }

  async function applyComplete() {
    setBusy(true);
    setError(null);
    const result = await apiJson(`/api/v1/appointments/${appointmentId}/complete`, {
      method: "POST",
      version: aggregateVersion,
      idempotencyKey: `dash-ops-${appointmentId}-${aggregateVersion}-complete`,
      fallbackMessage: "ثبت انجام خدمت ناموفق بود",
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.message || "ثبت انجام خدمت ناموفق بود");
      return;
    }
    setOpen(false);
    onChanged?.();
  }

  async function applyCheckIn() {
    setBusy(true);
    setError(null);
    const result = await apiJson(`/api/v1/appointments/${appointmentId}/check-in`, {
      method: "POST",
      version: aggregateVersion,
      idempotencyKey: `dash-ops-${appointmentId}-${aggregateVersion}-check-in`,
      fallbackMessage: "ثبت حضور ناموفق بود",
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.message || "ثبت حضور ناموفق بود");
      return;
    }
    setOpen(false);
    onChanged?.();
  }

  function run(action: ActionId) {
    if (action === "check-in" && canCheckIn) void applyCheckIn();
    else if (action === "complete" && canComplete) void applyComplete();
    else if (action === "cancel" && canCancel) {
      // Route through CancelPanel for coded reasons (not a silent RECEPTION_DASHBOARD).
      setOpen(false);
      onOpenDetail?.("cancel");
    } else if (action === "reschedule" && canReschedule) {
      setOpen(false);
      onOpenDetail?.("reschedule");
    } else if (action === "not-performed") {
      // Distinct from NO_SHOW — require detail confirmation / reason flow.
      setOpen(false);
      onOpenDetail?.("outcome");
    } else if (action === "other") {
      setOpen(false);
      onOpenDetail?.("view");
    }
  }

  return (
    <div className="ds-ops-menu" data-testid="ops-status-menu">
      <div ref={triggerWrapRef}>
        <button
          ref={triggerRef}
          type="button"
          className="ds-ops-menu-trigger is-editable"
          aria-expanded={open}
          aria-controls={panelId}
          aria-haspopup="menu"
          data-testid="ops-status-trigger"
          onClick={() => setOpen((v) => !v)}
        >
          {badge}
        </button>
      </div>
      <Popover
        open={open}
        onClose={() => {
          setOpen(false);
          setError(null);
        }}
        anchorRef={triggerWrapRef}
        returnFocusRef={triggerRef}
        label="عملیات پذیرش"
        role="menu"
        testId="ops-status-panel"
        className="ds-ops-menu-panel"
      >
        <div id={panelId}>
          {canCheckIn && status === "CONFIRMED" ? (
            <button
              type="button"
              role="menuitem"
              className="ds-ops-menu-item"
              disabled={busy}
              data-testid="ops-action-check-in"
              onClick={() => run("check-in")}
            >
              <span className="ds-menu-icon" data-tone="teal"><Icon name="user" size="md" /></span> ثبت حضور
            </button>
          ) : null}
          {canComplete && status !== "COMPLETED" ? (
            <button
              type="button"
              role="menuitem"
              className="ds-ops-menu-item"
              disabled={busy}
              data-testid="ops-action-complete"
              onClick={() => run("complete")}
            >
              <span className="ds-menu-icon" data-tone="green"><Icon name="success" size="md" /></span> انجام شد
            </button>
          ) : null}
          {onOpenDetail && !terminal && status === "CONFIRMED" ? (
            <button
              type="button"
              role="menuitem"
              className="ds-ops-menu-item"
              disabled={busy}
              data-testid="ops-action-not-performed"
              onClick={() => run("not-performed")}
            >
              <span className="ds-menu-icon" data-tone="amber"><Icon name="alert" size="md" /></span> انجام نشد
            </button>
          ) : null}
          {canCancel && status !== "CANCELLED" ? (
            <button
              type="button"
              role="menuitem"
              className="ds-ops-menu-item"
              disabled={busy}
              data-testid="ops-action-cancel"
              onClick={() => run("cancel")}
            >
              <span className="ds-menu-icon" data-tone="red"><Icon name="calendarX" size="md" /></span> لغو نوبت
            </button>
          ) : null}
          {canReschedule ? (
            <button
              type="button"
              role="menuitem"
              className="ds-ops-menu-item"
              disabled={busy}
              data-testid="ops-action-reschedule"
              onClick={() => run("reschedule")}
            >
              <span className="ds-menu-icon" data-tone="blue"><Icon name="calendarClock" size="md" /></span> تغییر زمان نوبت
            </button>
          ) : null}
          {onOpenDetail ? <button
            type="button"
            role="menuitem"
            className="ds-ops-menu-item"
            disabled={busy}
            data-testid="ops-action-other"
            onClick={() => run("other")}
          >
            <span className="ds-menu-icon" data-tone="teal"><Icon name="info" size="md" /></span> {terminal ? "جزئیات نوبت" : "جزئیات و اصلاح وضعیت"}
          </button> : null}
          {error ? (
            <p className="px-2 py-1 text-xs text-[var(--ds-danger)]" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </Popover>
    </div>
  );
}
