"use client";

import { createContext, useEffect, useId, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { lockPageScroll } from "@/lib/scroll-lock";
import { Icon } from "./Icon";

type Props = {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  testId?: string;
  size?: "md" | "lg";
  /** "center" modal; "drawer" from inline-end (LEFT in RTL); "drawer-start" from inline-start (RIGHT in RTL). */
  placement?: "center" | "drawer" | "drawer-start";
  description?: string;
  footer?: ReactNode;
  headerActions?: ReactNode;
  closeTone?: "default" | "danger";
};

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/** Open dialogs, innermost last: only the top one handles Escape and focus trapping. */
export type DialogSurface = {
  id: string;
  logicalId: string;
  panel: HTMLElement | null;
  lastFocused: HTMLElement | null;
  toastSlot: HTMLDivElement | null;
  placement: NonNullable<Props["placement"]>;
  parent: DialogSurface | undefined;
};
export const DialogOrigin = createContext<string | null>(null);
const openStack: DialogSurface[] = [];
let nextSurface = 0;
const dialogListeners = new Set<() => void>();
function subscribeToDialogs(listener: () => void) {
  dialogListeners.add(listener);
  return () => { dialogListeners.delete(listener); };
}
export function currentDialogSurface() { return openStack.at(-1); }
export function findDialogSurface(id: string) { return openStack.find(surface => surface.id === id); }
export function dialogSurfaceForOrigin(logicalId: string) { return openStack.find(surface => surface.logicalId === logicalId); }
function notifyDialogListeners() {
  const top = currentDialogSurface();
  for (const surface of openStack) {
    if (surface.panel) surface.panel.inert = surface !== top;
  }
  const shell = document.querySelector<HTMLElement>(".ds-shell");
  if (shell) shell.inert = Boolean(top);
  dialogListeners.forEach((listener) => listener());
}
export function useDialogSurface() {
  return useSyncExternalStore(subscribeToDialogs, currentDialogSurface, () => undefined);
}

export function Dialog({ open, title, onClose, children, testId, size = "md", placement = "center", description, footer, headerActions, closeTone = "default" }: Props) {
  const descriptionId = useId();
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const toastSlot = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useLayoutEffect(() => {
    if (!open) return;
    const parent = openStack.at(-1);
    const panel = panelRef.current;
    const self: DialogSurface = { id: String(++nextSurface), logicalId: titleId, panel, lastFocused: null, toastSlot: toastSlot.current, placement, parent };
    const activeBeforeOpen = document.activeElement as HTMLElement | null;
    const previous = parent && !parent.panel?.contains(activeBeforeOpen)
      ? parent.lastFocused ?? parent.panel
      : activeBeforeOpen;
    openStack.push(self);
    notifyDialogListeners();
    const unlockScroll = lockPageScroll();

    function rememberFocus(event: FocusEvent) {
      if (event.target instanceof HTMLElement && panel?.contains(event.target)) {
        self.lastFocused = event.target;
      }
    }
    document.addEventListener("focusin", rememberFocus);
    const first =
      panel?.querySelector<HTMLElement>("[data-autofocus]") ??
      panel?.querySelector<HTMLElement>(".ds-dialog-body")?.querySelector<HTMLElement>(FOCUSABLE) ??
      panel?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? panel)?.focus({ preventScroll: true });

    function onKeyDown(event: KeyboardEvent) {
      if (openStack[openStack.length - 1] !== self) return;
      if (event.key === "Escape") {
        if (event.defaultPrevented || panel?.querySelector('[aria-haspopup="listbox"][aria-expanded="true"]')) return;
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !panel) return;
      const nodes = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(node => !node.closest("[inert]") &&
        node.getClientRects().length > 0 && getComputedStyle(node).visibility === "visible");
      if (!nodes.length) {
        event.preventDefault();
        return;
      }
      const firstNode = nodes[0];
      const lastNode = nodes[nodes.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && active === firstNode) {
        event.preventDefault();
        lastNode.focus();
      } else if (!event.shiftKey && active === lastNode) {
        event.preventDefault();
        firstNode.focus();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", rememberFocus);
      unlockScroll();
      const index = openStack.indexOf(self);
      if (index >= 0) openStack.splice(index, 1);
      notifyDialogListeners();
      const next = currentDialogSurface();
      if (previous?.isConnected && (!next || next.panel?.contains(previous))) previous.focus({ preventScroll: true });
      else (next?.lastFocused?.isConnected ? next.lastFocused : next?.panel)?.focus({ preventScroll: true });
    };
  }, [open, placement, titleId]);

  if (!open || typeof document === "undefined") return null;
  const drawer = placement !== "center";
  const overlayClass = `ds-overlay ${drawer ? "ds-overlay-drawer" : ""} ${placement === "drawer-start" ? "ds-overlay-drawer-start" : ""}`.trim();
  const panelClass = [
    "ds-dialog",
    placement === "drawer" ? "ds-drawer" : "",
    placement === "drawer-start" ? "ds-drawer ds-drawer-start" : "",
    size === "lg" && !drawer ? "ds-dialog-lg" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return createPortal(
    <div
      className={overlayClass}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        data-testid={testId}
        className={panelClass}
      >
        <div className="ds-dialog-head">
          <div className="min-w-0">
            <h3 id={titleId} className="text-lg font-bold">
              {title}
            </h3>
            {description ? (
              <p id={descriptionId} className="mt-0.5 text-sm text-[var(--ds-text-muted)]">
                {description}
              </p>
            ) : null}
          </div>
          <div className="ds-dialog-header-actions">
          {headerActions}
          <button
            type="button"
            className={`ds-btn ds-btn-subtle ds-btn-sm ds-btn-icon ${closeTone === "danger" ? "!text-[var(--ds-danger)]" : "!text-[var(--ds-text-muted)]"}`}
            aria-label="بستن"
            onClick={onClose}
          >
            <Icon name="close" size="sm" />
          </button>
          </div>
        </div>
        <div className="ds-dialog-toast-slot" ref={toastSlot} />
        <DialogOrigin.Provider value={titleId}>
          <div className="ds-dialog-body">{children}</div>
          {footer ? <div className="ds-dialog-footer">{footer}</div> : null}
        </DialogOrigin.Provider>
      </div>
    </div>,
    document.body,
  );
}
