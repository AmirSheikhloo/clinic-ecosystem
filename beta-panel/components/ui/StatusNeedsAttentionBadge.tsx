"use client";

import { useEffect, useRef } from "react";
import { Icon } from "./Icon";

type Props = {
  /** When true, allow at most two gentle pulses once per appointment id. */
  animate?: boolean;
  appointmentId?: string;
};

const seen = new Set<string>();

/**
 * Shared amber warning badge: نیازمند تعیین وضعیت (Task 34 §9 / DASH-03).
 * Pulses at most twice, then stays static. Respects prefers-reduced-motion.
 */
export function StatusNeedsAttentionBadge({ animate = true, appointmentId }: Props) {
  const badgeRef = useRef<HTMLSpanElement>(null);

  // This is a purely visual DOM animation, not business or React state.
  useEffect(() => {
    const badge = badgeRef.current;
    if (!badge || !animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const key = appointmentId || "anon";
    if (seen.has(key)) return;
    seen.add(key);
    badge.classList.add("is-pulse");
    const timer = window.setTimeout(() => badge.classList.remove("is-pulse"), 1600);
    return () => {
      window.clearTimeout(timer);
      badge.classList.remove("is-pulse");
    };
  }, [animate, appointmentId]);

  return (
    <span
      ref={badgeRef}
      className="ds-needs-status-badge"
      data-testid="needs-status-badge"
      role="status"
      aria-label="نیازمند تعیین وضعیت"
    >
      <Icon name="alert" size="sm" />
      <span>نیازمند تعیین وضعیت</span>
    </span>
  );
}
