import type { ReactNode } from "react";

type Props = {
  open: boolean;
  children: ReactNode;
  id?: string;
  testId?: string;
  /** Optional accessible name when the region is expanded. */
  label?: string;
};

/** Height-animated expandable region; hidden content is removed from the tab order. */
export function Collapsible({ open, children, id, testId, label }: Props) {
  return (
    <div
      id={id}
      className="ds-collapsible"
      data-open={open}
      data-testid={testId}
      role={open ? "region" : undefined}
      aria-label={open && label ? label : undefined}
      aria-hidden={!open}
    >
      <div inert={!open}>{children}</div>
    </div>
  );
}
