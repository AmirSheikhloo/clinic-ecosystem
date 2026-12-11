"use client";

/**
 * Viewport-aware popover built on Floating UI.
 * Escapes overflow clipping, flips/shifts into view, clamps height to available
 * viewport space, scrolls inside the panel, and never grows the document.
 */

import {
  autoUpdate,
  flip,
  FloatingFocusManager,
  FloatingPortal,
  offset,
  shift,
  size,
  useDismiss,
  useFloating,
  useInteractions,
  useRole,
  useTransitionStatus,
} from "@floating-ui/react";
import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";

const openPopovers: symbol[] = [];

type Props = {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  /** Element that regains focus when the popover closes with Escape; defaults to the anchor. */
  returnFocusRef?: RefObject<HTMLElement | null>;
  label: string;
  children: ReactNode;
  role?: "dialog" | "group" | "menu" | "listbox";
  className?: string;
  testId?: string;
  /** Which edge of the anchor the panel aligns to; RTL "start" is the right edge. */
  align?: "start" | "end";
  /** Preferred vertical side; flips automatically when space is insufficient. */
  side?: "top" | "bottom";
  /** Stretch panel to match the anchor width. */
  matchWidth?: boolean;
  animateExit?: boolean;
  maxPanelHeight?: number;
};

/**
 * Floating panel anchored to a control. Portaled with fixed positioning so it is
 * never clipped by dialogs or scroll containers.
 */
export function Popover({
  open,
  onClose,
  anchorRef,
  returnFocusRef,
  label,
  children,
  role = "group",
  className = "",
  testId,
  align = "start",
  side = "bottom",
  matchWidth = false,
  animateExit = false,
  maxPanelHeight = 320,
}: Props) {
  const placement = side === "top" ? (`top-${align}` as const) : (`bottom-${align}` as const);

  const { refs, floatingStyles, context } = useFloating({
    open,
    onOpenChange: (next) => {
      if (!next) onClose();
    },
    placement,
    strategy: "fixed",
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(6),
      flip({
        padding: 8,
        fallbackAxisSideDirection: "start",
        // Avoid flip↔size thrash at viewport edges (unstable option clicks in Playwright).
        fallbackStrategy: "initialPlacement",
      }),
      // Keep the menu reachable when a sticky shell or a relayout moves the anchor
      // to the edge of the visual viewport while the menu is open.
      shift({ padding: 8, crossAxis: true }),
      size({
        padding: 8,
        apply({ availableHeight, availableWidth, elements, rects }) {
          const maxH = Math.max(120, Math.min(maxPanelHeight, Math.floor(availableHeight)));
          const maxW = Math.max(160, Math.floor(availableWidth));
          Object.assign(elements.floating.style, {
            maxHeight: `${maxH}px`,
            maxWidth: `${maxW}px`,
            overflowY: "auto",
            overflowX: "hidden",
            ...(matchWidth
              ? { minWidth: `${rects.reference.width}px`, width: `${rects.reference.width}px` }
              : {}),
          });
        },
      }),
    ],
  });

  const dismiss = useDismiss(context, { outsidePress: true, escapeKey: false });
  const a11y = useRole(context, { role: role === "group" ? "dialog" : role });
  const { getFloatingProps } = useInteractions([dismiss, a11y]);
  const { isMounted } = useTransitionStatus(context, { duration: { open: 0, close: animateExit ? 160 : 0 } });

  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  useLayoutEffect(() => {
    if (!open) return;
    const key = Symbol("popover");
    openPopovers.push(key);
    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || openPopovers.at(-1) !== key) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onCloseRef.current();
    }
    // A portaled listbox must consume Escape before the parent dialog can see it.
    window.addEventListener("keydown", onEscape, true);
    return () => {
      openPopovers.splice(openPopovers.indexOf(key), 1);
      window.removeEventListener("keydown", onEscape, true);
    };
  }, [open]);

  // Bind the external anchor as the Floating UI reference.
  useLayoutEffect(() => {
    refs.setReference(anchorRef.current);
  }, [refs, anchorRef, open]);

  useEffect(() => {
    if (!open) return;
    const html = document.documentElement;
    const prev = html.style.overflowX;
    html.style.overflowX = "hidden";
    return () => {
      html.style.overflowX = prev;
    };
  }, [open]);

  // Restore focus only when transitioning open → closed (never on initial mount).
  // Mount-time focus was scrolling the page to bottom SelectMenus and shifting shell geometry.
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (open) {
      wasOpenRef.current = true;
      return;
    }
    if (!wasOpenRef.current) return;
    wasOpenRef.current = false;
    returnFocusRef?.current?.focus?.();
  }, [open, returnFocusRef]);

  if (!open && (!animateExit || !isMounted)) return null;

  const floatingProps = getFloatingProps();
  return (
    <FloatingPortal>
      <FloatingFocusManager context={context} modal={false} initialFocus={-1} returnFocus={false} disabled={!open}>
        <div
          // Floating UI requires binding setFloating during render.
          // eslint-disable-next-line react-hooks/refs -- Floating UI ref callback binder
          ref={refs.setFloating}
          style={floatingStyles}
          role={role}
          aria-label={label}
          tabIndex={-1}
          data-testid={testId}
          data-closing={!open || undefined}
          inert={!open}
          aria-hidden={!open || undefined}
          className={`ds-popover ds-floating-overlay ${className}`.trim()}
          {...floatingProps}
        >
          {children}
        </div>
      </FloatingFocusManager>
    </FloatingPortal>
  );
}
