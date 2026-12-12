import { NextResponse } from "next/server";
import { requireBetaPanelEnabled } from "@/lib/config";
import { REFRESH_COOKIE } from "@/lib/constants";
import { cookiesFromRequest } from "@/lib/request-cookies";
import { handleRouteError, jsonError, mapUpstream } from "@/lib/api-error";
import { backendFetch, getSessionToken, unauthorizedSession } from "@/lib/session";

export async function GET(request: Request) {
  try {
    requireBetaPanelEnabled();
    const token = await getSessionToken(request);
    if (!token) {
      return cookiesFromRequest(request).get(REFRESH_COOKIE)?.value
        ? unauthorizedSession(request)
        : jsonError(401, "authentication_required", "Authentication required");
    }
    const upstream = await backendFetch("/api/v1/auth/me", {}, request);
    const data = await upstream.json().catch(() => ({}));
    if (upstream.status === 401) {
      return unauthorizedSession(request, data.detail?.error);
    }
    if (!upstream.ok) {
      return mapUpstream(upstream, data);
    }
    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return handleRouteError(err);
  }
}
