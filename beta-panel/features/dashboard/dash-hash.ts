import { parseUuidQueryParam } from "@/lib/deep-links";

/** Parse `#dash-<filter>?open=<uuid>` style dashboard hashes. */
export function parseDashboardHash(hash: string): { filter: string; openId: string | null } {
  const raw = hash.replace(/^#/, "").trim();
  if (!raw.startsWith("dash-")) {
    return { filter: "today", openId: null };
  }
  const rest = raw.slice("dash-".length);
  const qIdx = rest.indexOf("?");
  const keyPart = (qIdx >= 0 ? rest.slice(0, qIdx) : rest).trim();
  const queryPart = qIdx >= 0 ? rest.slice(qIdx + 1) : "";
  const filter = keyPart || "today";
  let openId: string | null = null;
  if (queryPart) {
    const params = new URLSearchParams(queryPart);
    openId = parseUuidQueryParam(params.get("open"));
  }
  return { filter, openId };
}

/** Online-booking toast deep link: dashboard online filter + optional detail open. */
export function onlineBookingDashboardHref(appointmentId?: string | null): string {
  if (appointmentId && parseUuidQueryParam(appointmentId)) {
    return `/dashboard#dash-online?open=${encodeURIComponent(appointmentId)}`;
  }
  return "/dashboard#dash-online";
}
