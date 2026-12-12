"use client";

import { CSRF_COOKIE } from "./constants";
import { describeError } from "./error-messages";

export {
  formatTehran,
  tehranLocalToUtcIso,
  tehranTodayYmd,
  tehranDayBoundsUtc,
  shiftTehranYmd,
  tehranYmdOf,
  utcIsoToTehranLocal,
} from "./tehran";
export {
  bookingFingerprint,
  groupBookingFingerprint,
  IdempotencyKeyStore,
  sortedConflictIds,
  type BookingIntent,
  type GroupBookingIntent,
  type GroupLineIntent,
} from "./booking";

function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  if (!match) return null;
  return decodeURIComponent(match.slice(name.length + 1));
}

export async function ensureCsrf(): Promise<string> {
  let token = readCookie(CSRF_COOKIE);
  if (!token) {
    await fetch("/api/auth/csrf", { method: "GET", credentials: "same-origin" });
    token = readCookie(CSRF_COOKIE);
  }
  if (!token) {
    throw new Error("CSRF token unavailable");
  }
  return token;
}

export type ApiErrorBody = {
  error?: string;
  message?: string;
  detail?: unknown;
};

export type OverlapConflict = {
  appointment_id: string;
  display_safe_patient_name?: string;
  booking_channel?: string;
  scheduled_start_at_utc?: string;
  scheduled_end_at_utc?: string;
};

export function extractOverlapConflicts(data: ApiErrorBody): OverlapConflict[] | null {
  const detail = data.detail;
  if (!detail || typeof detail !== "object") {
    if (data.error === "manual_overlap_acknowledgement_required") {
      return [];
    }
    return null;
  }
  const d = detail as {
    error?: string;
    conflicts?: OverlapConflict[];
  };
  if (
    d.error === "manual_overlap_acknowledgement_required"
    || data.error === "manual_overlap_acknowledgement_required"
  ) {
    return Array.isArray(d.conflicts) ? d.conflicts : [];
  }
  return null;
}

export const STAFF_SESSION_CHANNEL = "clinic-staff-session";
const SESSION_LOCK = STAFF_SESSION_CHANNEL;
const REFRESH_PATH = "/api/auth/session/refresh";

async function send(
  path: string, init: RequestInit & { csrf?: boolean } = {},
): Promise<Response> {
  const headers = new Headers(init.headers || {});
  if (init.csrf) headers.set("x-csrf-token", await ensureCsrf());
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return fetch(path, { ...init, headers, credentials: "same-origin", cache: "no-store" });
}

export async function renewStaffSession(force = true): Promise<Response> {
  if (!navigator.locks) {
    return Response.json({ error: "session_expired" }, { status: 401 });
  }
  return navigator.locks.request(SESSION_LOCK, async () => {
    if (!force) {
      // Another request or tab may already have completed this rotation.
      const current = await send("/api/auth/me");
      if (current.status !== 401) return current;
      const body = await current.clone().json().catch(() => ({})) as ApiErrorBody;
      if (body.error !== "access_refresh_required") return current;
    }
    return send(REFRESH_PATH, { method: "POST", csrf: true, keepalive: true });
  });
}

export async function apiFetch(
  path: string,
  init: RequestInit & { csrf?: boolean } = {},
): Promise<Response> {
  if (path === "/api/auth/logout" || path === "/api/auth/login") {
    const change = async () => {
      const result = await send(path, init);
      if (result.ok && typeof BroadcastChannel !== "undefined") {
        const channel = new BroadcastChannel(STAFF_SESSION_CHANNEL);
        channel.postMessage("session-changed");
        channel.close();
      }
      return result;
    };
    return navigator.locks ? navigator.locks.request(SESSION_LOCK, change) : change();
  }
  const response = await send(path, init);
  if (response.status !== 401) return response;
  const { error } = await response.clone().json().catch(() => ({})) as ApiErrorBody;
  if (error !== "access_refresh_required") return response;
  const renewal = await renewStaffSession(false);
  if (!renewal.ok) return renewal;
  // Only retry reads. An interrupted mutation may already have durable effects.
  if (!init.method || init.method.toUpperCase() === "GET") return send(path, init);
  return response;
}

export function formatApiError(data: ApiErrorBody, fallback: string): string {
  const nested =
    typeof data.detail === "object" && data.detail
      ? (data.detail as { error?: string; message?: string })
      : undefined;
  return describeError(data.error ?? nested?.error, data.message ?? nested?.message, fallback);
}
