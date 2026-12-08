"use client";

import { useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import {
  autoUpdate, flip, FloatingPortal, offset, shift, useDismiss,
  useFloating, useInteractions, useRole, useTransitionStatus,
} from "@floating-ui/react";
import { Icon } from "./Icon";
import type { IconName } from "./icon-paths";

type Props = Omit<ComponentPropsWithoutRef<"button">, "children"> & {
  icon: IconName;
  description: string;
  tooltipTestId?: string;
  tone: "info" | "warning";
};

type TooltipProps = Omit<Props, "icon" | "children"> & { children: ReactNode };

export function IconTooltip({ icon, ...props }: Props) {
  return <InformationalTooltip {...props}><Icon name={icon} size="sm" /></InformationalTooltip>;
}

export function InformationalTooltip({ children, description, tooltipTestId, tone, ...button }: TooltipProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [touched, setTouched] = useState(false);
  const open = hovered || focused || touched;
  function dismiss() {
    setHovered(false);
    setFocused(false);
    setTouched(false);
  }
  const { refs, floatingStyles, context } = useFloating({
    open, onOpenChange: (next) => { if (!next) dismiss(); }, placement: "top", strategy: "fixed",
    whileElementsMounted: autoUpdate,
    middleware: [offset(7), flip(), shift({ padding: 8 })],
  });
  const { isMounted, status } = useTransitionStatus(context, { duration: { open: 120, close: 120 } });
  const interactions = useInteractions([useDismiss(context), useRole(context, { role: "tooltip" })]);
  return (
    <>
      <button type="button" ref={refs.setReference} {...interactions.getReferenceProps({
        ...button,
        onPointerEnter: (event) => { if (event.pointerType === "mouse") setHovered(true); },
        onPointerLeave: (event) => { if (event.pointerType === "mouse") setHovered(false); },
        onPointerUp: (event) => { if (event.pointerType === "touch" || event.pointerType === "pen") setTouched(true); },
        onClick: (event) => {
          if (button.onClick) button.onClick(event);
          else setTouched(true);
        },
        onKeyDown: (event) => { if (event.key === "Escape" && open) { event.preventDefault(); dismiss(); } },
        onFocus: () => setFocused(true),
        onBlur: () => { setFocused(false); setTouched(false); },
      })}>
        {children}
      </button>
      {isMounted ? (
        <FloatingPortal>
          <div
            // eslint-disable-next-line react-hooks/refs -- Floating UI callback ref
            ref={refs.setFloating} style={floatingStyles} dir="rtl"
            className="ds-icon-tooltip" data-tone={tone} data-testid={tooltipTestId}
            {...interactions.getFloatingProps()}
            data-tooltip-state={status} aria-hidden={!open}
          >
            {description}
          </div>
        </FloatingPortal>
      ) : null}
    </>
  );
}
