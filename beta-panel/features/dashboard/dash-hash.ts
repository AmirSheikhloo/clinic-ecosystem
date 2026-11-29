import { parseUuidQueryParam } from "@/lib/deep-links";

export type OnlineReviewFilter = "all" | "unreviewed" | "reviewed";

/** Parse `#dash-<filter>?open=<uuid>&review=unreviewed|reviewed` style dashboard hashes. */
export function parseDashboardHash(hash: string): {
  filter: string;
  openId: string | null;
  review: OnlineReviewFilter;
} {
  const raw = hash.replace(/^#/, "").trim();
  if (!raw.startsWith("dash-")) {
    return { filter: "today", openId: null, review: "all" };
  }
  const rest = raw.slice("dash-".length);
  const qIdx = rest.indexOf("?");
  const keyPart = (qIdx >= 0 ? rest.slice(0, qIdx) : rest).trim();
  const queryPart = qIdx >= 0 ? rest.slice(qIdx + 1) : "";
  const filter = keyPart || "today";
  let openId: string | null = null;
  let review: OnlineReviewFilter = filter === "online" ? "unreviewed" : "all";
  if (queryPart) {
    const params = new URLSearchParams(queryPart);
    openId = parseUuidQueryParam(params.get("open"));
    const rawReview = (params.get("review") || "").trim().toLowerCase();
    if (rawReview === "all" || rawReview === "unreviewed" || rawReview === "reviewed") {
      review = rawReview;
    }
  }
  if (filter !== "online") review = "all";
  return { filter, openId, review };
}

/** Build dashboard hash preserving optional open + online review soft-nav. */
export function buildDashboardHash(
  filter: string,
  opts?: { openId?: string | null; review?: OnlineReviewFilter },
): string {
  const key = filter || "today";
  const params = new URLSearchParams();
  if (opts?.openId && parseUuidQueryParam(opts.openId)) {
    params.set("open", opts.openId);
  }
  if (key === "online" && opts?.review && opts.review !== "all") {
    params.set("review", opts.review);
  }
  const qs = params.toString();
  return qs ? `#dash-${key}?${qs}` : `#dash-${key}`;
}

/** Online-booking toast deep link: dashboard online filter + optional detail open. */
export function onlineBookingDashboardHref(appointmentId?: string | null): string {
  if (appointmentId && parseUuidQueryParam(appointmentId)) {
    return `/dashboard${buildDashboardHash("online", { openId: appointmentId, review: "unreviewed" })}`;
  }
  return `/dashboard${buildDashboardHash("online", { review: "unreviewed" })}`;
}
