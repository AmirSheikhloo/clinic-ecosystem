"use client";

import { useState, type ComponentPropsWithoutRef } from "react";
import {
  autoUpdate, flip, FloatingPortal, offset, shift, useDismiss,
  useFloating, useInteractions, useRole,
} from "@floating-ui/react";
import { Icon } from "./Icon";
import type { IconName } from "./icon-paths";

type Props = Omit<ComponentPropsWithoutRef<"button">, "children"> & {
  icon: IconName;
  description: string;
  tooltipTestId?: string;
  tone: "info" | "warning";
};

export function IconTooltip({ icon, description, tooltipTestId, tone, ...button }: Props) {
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
  const interactions = useInteractions([useDismiss(context), useRole(context, { role: "tooltip" })]);
  return (
    <>
      <button type="button" ref={refs.setReference} {...interactions.getReferenceProps({
        ...button,
        onPointerEnter: (event) => { if (event.pointerType === "mouse") setHovered(true); },
        onPointerLeave: (event) => { if (event.pointerType === "mouse") setHovered(false); },
        onPointerUp: (event) => { if (event.pointerType === "touch" || event.pointerType === "pen") setTouched(true); },
        onFocus: () => setFocused(true),
        onBlur: () => { setFocused(false); setTouched(false); },
      })}>
        <Icon name={icon} size="sm" />
      </button>
      {open ? (
        <FloatingPortal>
          <div
            // eslint-disable-next-line react-hooks/refs -- Floating UI callback ref
            ref={refs.setFloating} style={floatingStyles} dir="rtl"
            className="ds-icon-tooltip" data-tone={tone} data-testid={tooltipTestId}
            {...interactions.getFloatingProps()}
          >
            {description}
          </div>
        </FloatingPortal>
      ) : null}
    </>
  );
}
