/**
 * Testable BFF handlers used by app/api route modules.
 * Cookie jar access is injected so tests exercise the real security path.
 */
import { NextResponse } from "next/server";
import { handleRouteError, jsonError, mapUpstream } from "./api-error";
import { backendBaseUrl, CSRF_COOKIE, requireBetaPanelEnabled, SESSION_COOKIE } from "./config";
import { csrfCookieOptions, sessionCookieOptions } from "./cookies";
import { evaluateCsrf } from "./csrf";
import { REFRESH_COOKIE } from "./constants";
import { backendFetch, clearSessionCookies, requireCsrf, setRefreshCookie, unauthorizedSession } from "./session";

export type CookieReader = {
  get: (name: string) => { value: string } | undefined;
};

export async function handleCsrfGet(request: Request): Promise<NextResponse> {
  try {
    requireBetaPanelEnabled();
    const csrf = crypto.randomUUID().replace(/-/g, "");
    const response = NextResponse.json({ ok: true });
    response.cookies.set(CSRF_COOKIE, csrf, csrfCookieOptions(request, 60 * 60));
    return response;
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function handleLoginPost(
  request: Request,
  cookies: CookieReader,
  fetchImpl: typeof fetch = fetch,
): Promise<NextResponse> {
  try {
    requireBetaPanelEnabled();
    evaluateCsrf({
      headerToken: request.headers.get("x-csrf-token"),
      cookieToken: cookies.get(CSRF_COOKIE)?.value,
      origin: request.headers.get("origin"),
      requestUrl: request.url,
      hostHeader: request.headers.get("host"),
    });
    const body = await request.json();
    const login = String(body.login_identifier || "").trim();
    const password = String(body.password || "");
    if (!login || !password) {
      return jsonError(400, "validation_error", "Login and password are required");
    }
    const upstream = await fetchImpl(`${backendBaseUrl()}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ login_identifier: login, password }),
      cache: "no-store",
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      return mapUpstream(upstream, data);
    }
    const response = NextResponse.json({
      account_id: data.account_id,
      tenant_id: data.tenant_id,
      expires_in: data.expires_in,
    }, { headers: { "Cache-Control": "no-store" } });
    if (typeof data.refresh_credential === "string" && typeof data.absolute_expires_at_utc === "string") {
      setRefreshCookie(response, request, data.refresh_credential, data.absolute_expires_at_utc);
    }
    response.cookies.set(
      SESSION_COOKIE,
      String(data.access_token || ""),
      sessionCookieOptions(request, Number(data.expires_in) || 900),
    );
    const csrf = crypto.randomUUID().replace(/-/g, "");
    response.cookies.set(
      CSRF_COOKIE,
      csrf,
      csrfCookieOptions(request, data.refresh_credential ? 12 * 60 * 60 : Number(data.expires_in) || 900),
    );
    return response;
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function handleLogoutPost(
  request: Request,
  cookies: CookieReader,
  fetchImpl: typeof fetch = fetch,
): Promise<NextResponse> {
  try {
    requireBetaPanelEnabled();
    evaluateCsrf({
      headerToken: request.headers.get("x-csrf-token"),
      cookieToken: cookies.get(CSRF_COOKIE)?.value,
      origin: request.headers.get("origin"),
      requestUrl: request.url,
      hostHeader: request.headers.get("host"),
    });
    const credential = cookies.get(REFRESH_COOKIE)?.value;
    if (credential) {
      const upstream = await fetchImpl(`${backendBaseUrl()}/api/v1/auth/session/logout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential }),
        cache: "no-store",
      });
      if (!upstream.ok) return mapUpstream(upstream, await upstream.json().catch(() => ({})));
    }
    const response = NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    clearSessionCookies(response, request);
    return response;
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function handleAppointmentsGet(
  request: Request,
  cookies: CookieReader,
  fetchImpl: typeof fetch = fetch,
): Promise<NextResponse> {
  try {
    requireBetaPanelEnabled();
    const { searchParams } = new URL(request.url);
    const start = searchParams.get("start_at_utc") || "";
    const end = searchParams.get("end_at_utc") || "";
    const token = cookies.get(SESSION_COOKIE)?.value;
    const headers = new Headers();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    const upstream = await fetchImpl(
      `${backendBaseUrl()}/api/v1/appointments?start_at_utc=${encodeURIComponent(start)}&end_at_utc=${encodeURIComponent(end)}`,
      { headers, cache: "no-store" },
    );
    const data = await upstream.json().catch(() => ({}));
    if (upstream.status === 401) {
      return unauthorizedSession(request, data.detail?.error === "invalid_token" ? undefined : data.detail?.error,
        Boolean(cookies.get(REFRESH_COOKIE)?.value));
    }
    if (!upstream.ok) {
      return mapUpstream(upstream, data);
    }
    return NextResponse.json(data);
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function handleAppointmentsPost(
  request: Request,
  cookies: CookieReader,
  fetchImpl: typeof fetch = fetch,
): Promise<NextResponse> {
  try {
    requireBetaPanelEnabled();
    evaluateCsrf({
      headerToken: request.headers.get("x-csrf-token"),
      cookieToken: cookies.get(CSRF_COOKIE)?.value,
      origin: request.headers.get("origin"),
      requestUrl: request.url,
      hostHeader: request.headers.get("host"),
    });
    const body = await request.json();
    const idempotencyKey = String(
      request.headers.get("idempotency-key")
        || body.idempotency_key
        || crypto.randomUUID(),
    );
    const token = cookies.get(SESSION_COOKIE)?.value;
    const headers = new Headers({
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    });
    if (token) headers.set("Authorization", `Bearer ${token}`);
    const upstream = await fetchImpl(`${backendBaseUrl()}/api/v1/appointments`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      cache: "no-store",
    });
    const data = await upstream.json().catch(() => ({}));
    if (upstream.status === 401) {
      return unauthorizedSession(request, data.detail?.error === "invalid_token" ? undefined : data.detail?.error,
        Boolean(cookies.get(REFRESH_COOKIE)?.value));
    }
    if (!upstream.ok) {
      return mapUpstream(upstream, data);
    }
    return NextResponse.json(data, { status: upstream.status });
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function handleSessionPost(request: Request, cookies: CookieReader, operation: "refresh" | "activity") {
  try {
    requireBetaPanelEnabled();
    await requireCsrf(request);
    if (operation === "activity") {
      const upstream = await backendFetch("/api/v1/auth/session/activity", { method: "POST" }, request);
      const data = await upstream.json().catch(() => ({}));
      if (upstream.status === 401) return unauthorizedSession(request, data.detail?.error);
      if (!upstream.ok) return mapUpstream(upstream, data);
      return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
    }
    const credential = cookies.get(REFRESH_COOKIE)?.value;
    if (!credential) return unauthorizedSession(request);

    // Re-check the verified access cookie after waiting for another tab's renewal.
    if (cookies.get(SESSION_COOKIE)?.value) {
      const current = await backendFetch("/api/v1/auth/me", {}, request);
      const data = await current.json().catch(() => ({}));
      if (current.ok && Date.parse(data.access_expires_at_utc) - Date.now() > 60_000) {
        return NextResponse.json({ renewed: false }, { headers: { "Cache-Control": "no-store" } });
      }
      if (!current.ok && current.status !== 401) return mapUpstream(current, data);
    }
    const upstream = await fetch(`${backendBaseUrl()}/api/v1/auth/session/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential }),
      cache: "no-store",
    });
    const data = await upstream.json().catch(() => ({}));
    if (upstream.status === 401) {
      const response = mapUpstream(upstream, data);
      clearSessionCookies(response, request);
      return response;
    }
    if (!upstream.ok) return mapUpstream(upstream, data);
    const response = NextResponse.json({ renewed: true }, { headers: { "Cache-Control": "no-store" } });
    response.cookies.set(SESSION_COOKIE, data.access_token, sessionCookieOptions(request, data.expires_in));
    setRefreshCookie(response, request, data.refresh_credential, data.absolute_expires_at_utc);
    return response;
  } catch (err) {
    return handleRouteError(err);
  }
}
