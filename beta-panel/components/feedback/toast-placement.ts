import type { DialogSurface } from "@/components/ui/Dialog";

type Box = { left: number; right: number; top: number; bottom: number };
type Placement = { left: number; top: number; width: number; maxHeight: number; edge: string; clipped: boolean; reserve: number };

export const TOAST_CLEARANCE = 16;
const MAX_WIDTH = 416;
const MIN_WIDTH = 232;

export function toastPlacement(width: number, heightForWidth: (width: number) => number, expanded: boolean, allowClip: boolean, host: HTMLElement, surface?: DialogSurface): Placement | null {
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
    // The sticky header is outside the notification lane. Reserve its height,
    // not a moving document-coordinate bottom during scroll.
    top: viewport.top + (header?.height ?? 0),
    bottom: viewport.bottom,
  };
  const dialog = surface?.panel;
  const panel = dialog?.getBoundingClientRect();
  const inset = TOAST_CLEARANCE;
  const active = document.activeElement;
  const attempts: { box: Box; edge: string; bottom?: boolean; internal?: boolean }[] = [];
  if (panel && dialog) {
    if (surface.placement === "drawer") {
      attempts.push({ box: { ...page, left: Math.max(page.left, panel.right) }, edge: "drawer-adjacent" });
    } else if (surface.placement === "drawer-start") {
      attempts.push({ box: { ...page, right: Math.min(page.right, panel.left) }, edge: "drawer-adjacent" });
    } else {
      attempts.push(
        { box: { ...viewport, left: panel.right }, edge: "dialog-adjacent" },
        { box: { ...viewport, right: panel.left }, edge: "dialog-adjacent" },
        { box: { ...viewport, left: panel.left, right: panel.right, bottom: panel.top }, edge: "dialog-above", bottom: true },
        { box: { ...viewport, left: panel.left, right: panel.right, top: panel.bottom }, edge: "dialog-below" },
      );
    }
    const body = dialog.querySelector<HTMLElement>(":scope > .ds-dialog-body");
    if (body) {
      const bounds = body.getBoundingClientRect();
      const contentLeft = bounds.left + body.clientLeft;
      const box = {
        left: Math.max(contentLeft, viewport.left),
        right: Math.min(contentLeft + body.clientWidth, viewport.right),
        top: Math.max(bounds.top, viewport.top),
        bottom: Math.min(bounds.bottom, viewport.bottom),
      };
      attempts.push({ box, edge: "dialog-safe", bottom: true, internal: true });
      if (active instanceof HTMLElement && body.contains(active)) {
        attempts.push({ box, edge: "dialog-safe-top", internal: true });
      }
    }
  } else {
    // Ordinary scrolling content passes behind the fixed page notification.
    attempts.push({ box: page, edge: "page-top" });
  }

  const canClip = allowClip || expanded;
  for (const clip of canClip ? [false, true] : [false]) {
    for (const { box, edge, bottom, internal } of attempts) {
      const usableWidth = Math.min(width, MAX_WIDTH, box.right - box.left - 2 * inset);
      const minimum = Math.min(MIN_WIDTH, viewport.right - viewport.left - 2 * inset);
      if (usableWidth < minimum) continue;
      const left = box.left + inset;
      let first = box.top + inset;
      let last = box.bottom - inset;
      if (internal && active instanceof HTMLElement && dialog?.contains(active) && !host.contains(active)) {
        const focused = active.getBoundingClientRect();
        if (left < focused.right + inset && left + usableWidth > focused.left - inset &&
            first < focused.bottom && last > focused.top) {
          if (bottom) first = Math.max(first, focused.bottom + inset);
          else last = Math.min(last, focused.top - inset);
        }
      }
      const available = last - first;
      const height = heightForWidth(usableWidth);
      const preferred = expanded ? Math.min(320, height) : height;
      if (available < 36 || (!clip && preferred > available)) continue;
      const maxHeight = Math.min(preferred, available);
      const top = bottom ? last - maxHeight : first;
      return {
        left: left - (panel ? panel.left + (dialog?.clientLeft ?? 0) : 0),
        top: top - (panel ? panel.top + (dialog?.clientTop ?? 0) : 0),
        width: usableWidth,
        maxHeight,
        edge,
        clipped: maxHeight < height,
        // A persistent lane cannot trap the last body action beneath it.
        // Reserve scrolling room without changing the panel or the current scroll position.
        reserve: internal && bottom ? maxHeight + inset : 0,
      };
    }
  }
  return null;
}
