export type ToastTone = "ok" | "danger" | "info" | "warning";

type QueueItem = {
  id: number;
  tone: ToastTone;
  message: string;
  href?: string;
  action?: unknown;
  dedupeKey?: string;
  undoAt?: unknown;
  leaving: boolean;
};

const MAX_VISIBLE_TOASTS = 4;

export function isPersistentToast(item: Pick<QueueItem,"tone"|"href"|"action"|"undoAt">): boolean {
  return item.tone === "danger" || (!item.undoAt && Boolean(item.action || item.href));
}

export function enqueueToast<T extends QueueItem>(current: T[], next: T): T[] {
  if (next.undoAt) return [...current.filter(item => !item.undoAt), next];
  const undo = current.filter(item => item.undoAt);
  const notices = current.filter(item => !item.undoAt);
  const duplicate = notices.find(item => !item.leaving && (
    next.dedupeKey ? item.dedupeKey === next.dedupeKey :
    !item.dedupeKey && !next.action && !item.action &&
    item.tone === next.tone && item.message === next.message && item.href === next.href
  ));
  const updated = duplicate
    ? notices.map(item => item.id === duplicate.id ? {...next,id:duplicate.id} : item)
    : [...notices,next];
  const protectedCount = updated.filter(isPersistentToast).length;
  const transientSlots = Math.max(0, MAX_VISIBLE_TOASTS - protectedCount);
  const transient = transientSlots > 0 ? updated.filter(item=>!isPersistentToast(item)).slice(-transientSlots) : [];
  const retained = new Set(transient.map(item=>item.id));
  return [...updated.filter(item=>isPersistentToast(item)||retained.has(item.id)), ...undo];
}

export function toastWindow<T extends QueueItem>(items:T[]): { visible:T[]; waiting:number } {
  const notices = items.filter(item => !item.undoAt);
  return {visible:notices.slice(0,MAX_VISIBLE_TOASTS), waiting:Math.max(0,notices.length-MAX_VISIBLE_TOASTS)};
}
