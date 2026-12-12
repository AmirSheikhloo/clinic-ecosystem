export type ToastTone = "ok" | "danger" | "info" | "warning";

type QueueItem = {
  id: number;
  tone: ToastTone;
  message: string;
  href?: string;
  action?: unknown;
  dedupeKey?: string;
  originKey?: string;
  timedUndo?: boolean;
  leaving: boolean;
};

export const MAX_VISIBLE_TOASTS = 4;
const TRANSIENT_LIMIT = 4;

export function isPersistentToast(item: Pick<QueueItem, "tone" | "href" | "action" | "timedUndo">): boolean {
  return item.tone === "danger" || (!item.timedUndo && Boolean(item.action || item.href));
}

export function enqueueToast<T extends QueueItem>(current: T[], next: T): T[] {
  const duplicate = next.dedupeKey && current.find(item => !item.leaving && item.dedupeKey === next.dedupeKey &&
    item.originKey === next.originKey && item.tone === next.tone && item.message === next.message);
  if (duplicate && !next.timedUndo) {
    return current.map(item => item === duplicate ? { ...item, action: next.action, href: next.href } : item);
  }
  const notices = [...current.filter(item => !next.timedUndo || !item.timedUndo), next];
  const transient = notices.filter(item => !item.timedUndo && !isPersistentToast(item));
  const dropped = new Set(transient.slice(0, Math.max(0, transient.length - TRANSIENT_LIMIT)).map(item => item.id));
  return notices.filter(item => !dropped.has(item.id));
}

export function toastWindow<T extends QueueItem>(items: T[], limit = MAX_VISIBLE_TOASTS): { visible: T[]; waiting: number } {
  const undo = items.find(item => item.timedUndo);
  const protectedItems = items.filter(isPersistentToast);
  const optional = items.filter(item => !isPersistentToast(item) && !item.timedUndo).reverse();
  const ordered = [...protectedItems, ...optional];
  if (undo) ordered.splice(Math.max(0, limit - 1), 0, undo);
  return { visible: ordered.slice(0, limit), waiting: ordered.slice(limit).filter(isPersistentToast).length };
}

export function spendToastTime(remaining: number, elapsed: number, usable: boolean) {
  return usable ? Math.max(0, remaining - Math.max(0, elapsed)) : remaining;
}
