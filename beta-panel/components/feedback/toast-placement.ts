import type { DialogSurface } from "@/components/ui/Dialog";

type Box = { left: number; right: number; top: number; bottom: number };
type Placement = { left: number; top: number; width: number; maxHeight: number; edge: string };

export const TOAST_CLEARANCE = 16;
const MAX_WIDTH = 416;
const MIN_WIDTH = 232;
const ACTIONS = 'a[href], button, input, select, textarea, summary, [role="button"], [contenteditable="true"], [tabindex="0"]';

function intersects(a: Box, b: Box, clearance: number) {
  return a.left < b.right + clearance && a.right > b.left - clearance &&
    a.top < b.bottom + clearance && a.bottom > b.top - clearance;
}

export function toastPlacement(width: number, heightForWidth: (width: number) => number, expanded: boolean, host: HTMLElement, surface?: DialogSurface): Placement | null {
  const visual = window.visualViewport;
  const hostStyle = getComputedStyle(host);
  const safeInset = (edge: string) => Number.parseFloat(hostStyle.getPropertyValue(`--toast-safe-${edge}`)) || 0;
  const visualLeft = visual?.offsetLeft ?? 0;
  const visualTop = visual?.offsetTop ?? 0;
  const viewport: Box = {
    left: Math.max(visualLeft, safeInset("left")),
    top: Math.max(visualTop, safeInset("top")),
    right: Math.min(document.documentElement.clientWidth - safeInset("right"), visualLeft + (visual?.width ?? innerWidth)),
    bottom: Math.min(document.documentElement.clientHeight - safeInset("bottom"), visualTop + (visual?.height ?? innerHeight)),
  };
  const shell = document.querySelector<HTMLElement>(".ds-main");
  const header = document.querySelector<HTMLElement>(".ds-topbar, [data-toast-page-header]")?.getBoundingClientRect();
  const main = shell?.getBoundingClientRect();
  const page: Box = {
    left: Math.max(viewport.left, main?.left ?? viewport.left),
    right: Math.min(viewport.right, main?.right ?? viewport.right),
    top: Math.max(viewport.top, header?.bottom ?? viewport.top),
    bottom: viewport.bottom,
  };
  const panel = surface?.panel?.getBoundingClientRect();
  const inset = TOAST_CLEARANCE;
  const controls = Array.from((surface?.panel ?? shell ?? document.body).querySelectorAll<HTMLElement>(ACTIONS))
    .filter(node => !host.contains(node) && !node.closest("[inert], [hidden], :disabled") &&
      node.getClientRects().length && getComputedStyle(node).visibility === "visible")
    .map(node => ({
      bounds: node.getBoundingClientRect(),
      minimum: node.closest('[data-testid="dashboard-day-toolbar"]') ? 8 : 0,
    }));
  const attempts: { box: Box; edge: string; bottom?: boolean }[] = [];
  if (panel) {
    if (surface?.placement === "drawer") {
      attempts.push({ box: { ...page, left: Math.max(page.left, panel.right) }, edge: "drawer-adjacent" });
    } else if (surface?.placement === "drawer-start") {
      attempts.push({ box: { ...page, right: Math.min(page.right, panel.left) }, edge: "drawer-adjacent" });
    } else {
      attempts.push(
        { box: { ...viewport, left: panel.right }, edge: "dialog-adjacent" },
        { box: { ...viewport, right: panel.left }, edge: "dialog-adjacent" },
        { box: { ...viewport, left: panel.left, right: panel.right, bottom: panel.top }, edge: "dialog-above", bottom: true },
        { box: { ...viewport, left: panel.left, right: panel.right, top: panel.bottom }, edge: "dialog-below" },
      );
    }
    const head = surface?.panel?.querySelector(".ds-dialog-head")?.getBoundingClientRect();
    const footer = surface?.panel?.querySelector(".ds-dialog-footer")?.getBoundingClientRect();
    attempts.push({ box: {
      left: Math.max(panel.left, viewport.left), right: Math.min(panel.right, viewport.right),
      top: Math.max(head?.bottom ?? panel.top, viewport.top), bottom: Math.min(footer?.top ?? panel.bottom, viewport.bottom),
    }, edge: "dialog-safe", bottom: true });
  } else {
    attempts.push({ box: page, edge: "page-top" });
    const heading = shell?.querySelector(".ds-page-header:has(.ds-page-header-actions)")?.getBoundingClientRect();
    if (heading && heading.top < page.top + 80 && heading.bottom > page.top) {
      attempts.push({ box: { ...page, top: heading.bottom }, edge: "page-heading" });
    }
    attempts.push({ box: page, edge: "page-bottom", bottom: true });
    // During scroll, a control can move into either preferred viewport anchor.
    // Search the remaining safe vertical gaps rather than losing the notice just
    // because the moving table boundary is not a suitable anchor.
    const gapTops = new Set(controls
      .filter(({ bounds }) => bounds.bottom > page.top && bounds.bottom < page.bottom)
      .map(({ bounds }) => bounds.bottom));
    for (const top of [...gapTops].sort((a, b) => a - b)) {
      attempts.push({ box: { ...page, top }, edge: "page-gap" });
    }
  }
  for (const strict of [true, false]) {
    for (const { box, edge, bottom } of attempts) {
      const available = box.bottom - box.top - 2 * inset;
      const maximum = Math.min(width, MAX_WIDTH, box.right - box.left - 2 * inset);
      const minimum = Math.min(MIN_WIDTH, viewport.right - viewport.left - 2 * inset);
      if (maximum < minimum || available < 36) continue;
      const left = box.left + inset;
      for (const usableWidth of new Set([maximum, minimum])) {
        const height = heightForWidth(usableWidth);
        const maxHeight = expanded ? Math.min(320, available) : height;
        const usableHeight = Math.min(height, maxHeight);
        if (available < usableHeight || usableHeight < 36) continue;
        const top = bottom ? box.bottom - inset - usableHeight : box.top + inset;
        const target = { left, top, right: left + usableWidth, bottom: top + usableHeight };
        if (controls.some(control => intersects(target, control.bounds, strict ? inset : control.minimum))) continue;
        // The host stays inside the modal's focus trap, relative to the panel padding box.
        return { left: left - (panel ? panel.left + (surface?.panel?.clientLeft ?? 0) : 0),
          top: top - (panel ? panel.top + (surface?.panel?.clientTop ?? 0) : 0), width: usableWidth, maxHeight, edge };
      }
    }
  }
  return null;
}
