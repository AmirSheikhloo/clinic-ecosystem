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
  canComplete?: boolean;
  canCancel?: boolean;
  canNoShow?: boolean;
  canReschedule?: boolean;
  onChanged?: () => void;
  /** Open appointment detail / reschedule flow for complex outcomes. */
  onOpenDetail?: (mode?: "view" | "reschedule" | "cancel" | "outcome") => void;
};

type ActionId = "complete" | "not-performed" | "cancel" | "reschedule" | "other";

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
  canComplete = true,
  canCancel = true,
  canNoShow = true,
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
  const [otherOpen, setOtherOpen] = useState(false);

  const terminal = status === "COMPLETED" || status === "CANCELLED" || status === "NO_SHOW";
  const editable = !!canEdit && !terminal;

  const badge = (
    <OperationalStatusBadge status={status} needsStatus={needsStatus} appointmentId={appointmentId} />
  );

  if (!editable) {
    return (
      <span className="ds-ops-readonly" data-testid="ops-status-readonly">
        {badge}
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

  async function applyCancel() {
    setBusy(true);
    setError(null);
    const result = await apiJson(`/api/v1/appointments/${appointmentId}/cancel`, {
      method: "POST",
      version: aggregateVersion,
      body: { reason: "RECEPTION_DASHBOARD" },
      idempotencyKey: `dash-ops-${appointmentId}-${aggregateVersion}-cancel`,
      fallbackMessage: "لغو نوبت ناموفق بود",
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.message || "لغو نوبت ناموفق بود");
      return;
    }
    setOpen(false);
    onChanged?.();
  }

  async function applyNoShow() {
    setBusy(true);
    setError(null);
    const result = await apiJson(`/api/v1/appointments/${appointmentId}/no-show`, {
      method: "POST",
      version: aggregateVersion,
      idempotencyKey: `dash-ops-${appointmentId}-${aggregateVersion}-no-show`,
      fallbackMessage: "ثبت عدم حضور ناموفق بود",
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.message || "ثبت عدم حضور ناموفق بود");
      return;
    }
    setOpen(false);
    setOtherOpen(false);
    onChanged?.();
  }

  function run(action: ActionId) {
    if (action === "complete" && canComplete) void applyComplete();
    else if (action === "cancel" && canCancel) void applyCancel();
    else if (action === "reschedule" && canReschedule) {
      setOpen(false);
      onOpenDetail?.("reschedule");
    } else if (action === "not-performed") {
      // Distinct from NO_SHOW — require detail confirmation / reason flow.
      setOpen(false);
      onOpenDetail?.("outcome");
    } else if (action === "other") {
      setOtherOpen((v) => !v);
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
          <Icon name="chevronDown" size="sm" className="ds-ops-chevron" aria-hidden />
        </button>
      </div>
      <Popover
        open={open}
        onClose={() => {
          setOpen(false);
          setOtherOpen(false);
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
          {canComplete && status !== "COMPLETED" ? (
            <button
              type="button"
              role="menuitem"
              className="ds-ops-menu-item"
              disabled={busy}
              data-testid="ops-action-complete"
              onClick={() => run("complete")}
            >
              انجام شد
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            className="ds-ops-menu-item"
            disabled={busy}
            data-testid="ops-action-not-performed"
            onClick={() => run("not-performed")}
          >
            انجام نشد
          </button>
          {canCancel && status !== "CANCELLED" ? (
            <button
              type="button"
              role="menuitem"
              className="ds-ops-menu-item"
              disabled={busy}
              data-testid="ops-action-cancel"
              onClick={() => run("cancel")}
            >
              لغو نوبت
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
              تغییر زمان نوبت
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            className="ds-ops-menu-item"
            disabled={busy}
            data-testid="ops-action-other"
            onClick={() => run("other")}
            aria-expanded={otherOpen}
          >
            سایر عملیات / اصلاح وضعیت
          </button>
          {otherOpen ? (
            <div className="ds-ops-submenu" role="group" aria-label="سایر عملیات">
              {canNoShow && status !== "NO_SHOW" ? (
                <button
                  type="button"
                  role="menuitem"
                  className="ds-ops-menu-item"
                  disabled={busy}
                  data-testid="ops-action-no-show"
                  onClick={() => void applyNoShow()}
                >
                  عدم حضور (NO_SHOW)
                </button>
              ) : null}
              <button
                type="button"
                role="menuitem"
                className="ds-ops-menu-item"
                disabled={busy}
                data-testid="ops-action-detail"
                onClick={() => {
                  setOpen(false);
                  onOpenDetail?.("view");
                }}
              >
                جزئیات و اصلاح وضعیت
              </button>
            </div>
          ) : null}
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
