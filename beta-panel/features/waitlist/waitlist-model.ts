import { tehranLocalToUtcIso, utcIsoToTehranLocal } from "../../lib/tehran";

export const WAITLIST_STATUSES = ["OPEN", "CONTACTED", "CONVERTED", "CANCELLED", "EXPIRED"] as const;
export type WaitlistStatus = typeof WAITLIST_STATUSES[number];
export type WaitlistCounts = Record<WaitlistStatus, number>;

export function waitlistStatusFromUrl(raw: string | null): string {
  if (raw === null) return "OPEN";
  if (raw === "" || raw === "ALL") return "";
  return WAITLIST_STATUSES.some(status => status === raw) ? raw : "OPEN";
}

export function contactStateLabel(state: string): string {
  const labels: Record<string, string> = {
    NONE: "بدون تماس", PENDING: "در انتظار تماس", CONTACTED: "تماس انجام شد",
    UNREACHABLE: "در دسترس نبود", DECLINED: "عدم تمایل",
  };
  return labels[state] ?? "نامشخص";
}

export function isActiveWaitlistStatus(status: string): boolean {
  return status === "OPEN" || status === "CONTACTED";
}

type WindowResult =
  | { ok: true; start: string | null; end: string | null }
  | { ok: false; message: string };

export function preferredWindow(date: string, from: string, to: string): WindowResult {
  if (!date && !from && !to) return { ok: true, start: null, end: null };
  if (!date || !from || !to) return { ok: false, message: "تاریخ و هر دو ساعت بازه ترجیحی را وارد کنید یا هر سه را خالی بگذارید." };
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !time.test(from) || !time.test(to)) {
    return { ok: false, message: "تاریخ یا ساعت بازه ترجیحی معتبر نیست." };
  }
  if (from >= to) return { ok: false, message: "پایان بازه ترجیحی باید بعد از شروع باشد." };
  try {
    const start = tehranLocalToUtcIso(date + "T" + from);
    const end = tehranLocalToUtcIso(date + "T" + to);
    if (utcIsoToTehranLocal(start) !== date + "T" + from || utcIsoToTehranLocal(end) !== date + "T" + to) {
      return { ok: false, message: "تاریخ یا ساعت بازه ترجیحی معتبر نیست." };
    }
    return { ok: true, start, end };
  } catch {
    return { ok: false, message: "تاریخ یا ساعت بازه ترجیحی معتبر نیست." };
  }
}

/** Per-form memory only: uncertain retries reuse a key; successful creates rotate it. */
export class WaitlistCreateIntent {
  private keys = new Map<string, string>();
  keyFor(payload: object, createKey = () => crypto.randomUUID()): string {
    const fingerprint = JSON.stringify(payload);
    const existing = this.keys.get(fingerprint);
    if (existing) return existing;
    const key = createKey();
    this.keys.set(fingerprint, key);
    return key;
  }
  complete(payload: object): void {
    this.keys.delete(JSON.stringify(payload));
  }
}
