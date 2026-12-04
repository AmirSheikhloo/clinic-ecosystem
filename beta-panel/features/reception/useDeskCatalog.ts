"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useSession } from "@/components/session/SessionProvider";
import { parseUuidQueryParam } from "@/lib/deep-links";
import { apiFetch, formatApiError, type ApiErrorBody } from "@/lib/client";
import type { Resource } from "@/lib/resources";
import type { RequirementsState, Service } from "./types";

/**
 * Services, resources and per-service requirements for the booking form.
 * Requirement loads are token-guarded so a stale response never overwrites a newer service.
 */
export function useDeskCatalog(onServiceChange: () => void) {
  const router = useRouter();
  const { status } = useSession();
  const requestedServiceId = parseUuidQueryParam(useSearchParams().get("service"));
  const [catalogReady, setCatalogReady] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [resources, setResources] = useState<Resource[]>([]);
  const [serviceId, setServiceId] = useState("");
  const [durationOverride, setDurationOverride] = useState<number | null>(null);
  const [requirementsState, setRequirementsState] = useState<RequirementsState>({ status: "idle" });
  const reqToken = useRef(0);
  const appliedServiceDeepLink = useRef<string | null>(null);

  useEffect(() => {
    if (status !== "ready") return;
    let cancelled = false;
    let lastLoadAt = 0;
    async function boot(force = false) {
      const now = Date.now();
      // Focus/visibility refresh is helpful after catalog admin edits, but must not
      // storm the API on every tab switch while the receptionist is booking.
      if (!force && now - lastLoadAt < 30_000) return;
      lastLoadAt = now;
      try {
        const [svcRes, resRes] = await Promise.all([
          apiFetch("/api/catalog/services"),
          apiFetch("/api/catalog/resources"),
        ]);
        if (cancelled) return;
        if (svcRes.status === 401 || resRes.status === 401) {
          router.replace("/login?expired=1");
          return;
        }
        if (!svcRes.ok || !resRes.ok) {
          setCatalogError("بارگذاری فهرست خدمات/منابع ناموفق بود");
          return;
        }
        const svcData = await svcRes.json();
        const resData = await resRes.json();
        if (cancelled) return;
        setServices(svcData.items || []);
        setResources(resData.items || []);
        setCatalogError(null);
        setCatalogReady(true);
      } catch {
        if (!cancelled) setCatalogError("ارتباط برای آماده‌سازی میز پذیرش برقرار نشد");
      }
    }
    void boot(true);

    function onVisible() {
      if (document.visibilityState === "visible") void boot();
    }
    function onFocus() {
      void boot();
    }
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
    };
  }, [router, status]);

  useEffect(() => {
    if (!serviceId) return;
    if (requirementsState.status !== "loading") return;
    if (requirementsState.serviceId !== serviceId) return;

    const token = reqToken.current;
    const requestedServiceId = serviceId;

    async function loadRequirements() {
      try {
        const response = await apiFetch(
          `/api/catalog/resources?service_id=${encodeURIComponent(requestedServiceId)}`,
        );
        if (token !== reqToken.current) return;
        if (response.status === 401) {
          router.replace("/login?expired=1");
          return;
        }
        if (!response.ok) {
          const data = (await response.json().catch(() => ({}))) as ApiErrorBody;
          if (token !== reqToken.current) return;
          setRequirementsState({
            status: "error",
            serviceId: requestedServiceId,
            message: formatApiError(data, "خواندن الزامات منابع ناموفق بود"),
          });
          return;
        }
        const data = await response.json();
        if (token !== reqToken.current) return;
        setRequirementsState({ status: "ready", serviceId: requestedServiceId, items: data.items || [] });
      } catch {
        if (token !== reqToken.current) return;
        setRequirementsState({
          status: "error",
          serviceId: requestedServiceId,
          message: "ارتباط برای خواندن الزامات منابع برقرار نشد",
        });
      }
    }
    void loadRequirements();
  }, [serviceId, requirementsState, router]);

  function changeService(nextServiceId: string) {
    reqToken.current += 1;
    setServiceId(nextServiceId);
    setDurationOverride(null);
    onServiceChange();
    setRequirementsState(
      nextServiceId ? { status: "loading", serviceId: nextServiceId } : { status: "idle" },
    );
  }

  // External URL synchronization: apply only the latest committed URL/catalog snapshot.
  // The cancelable microtask prevents superseded effects from clearing the current intent.
  useEffect(() => {
    if (!catalogReady) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      if (requestedServiceId) {
        if (appliedServiceDeepLink.current === requestedServiceId) return;
        if (!services.some((s) => s.id === requestedServiceId)) return;
        appliedServiceDeepLink.current = requestedServiceId;
        changeService(requestedServiceId);
      } else if (appliedServiceDeepLink.current) {
        appliedServiceDeepLink.current = null;
        changeService("");
      }
    });
    return () => { cancelled = true; };
    // Only react to the external deep-link and catalog, not local service edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalogReady, requestedServiceId, services]);

  const catalogDuration = useMemo(
    () => services.find((s) => s.id === serviceId)?.default_duration_minutes || 30,
    [services, serviceId],
  );
  const durationMinutes = durationOverride ?? catalogDuration;

  const requirementsReady =
    !!serviceId && requirementsState.status === "ready" && requirementsState.serviceId === serviceId;

  const requirements = useMemo(
    () => (requirementsReady && requirementsState.status === "ready" ? requirementsState.items : []),
    [requirementsReady, requirementsState],
  );

  return {
    sessionStatus: status,
    catalogReady,
    catalogError,
    services,
    resources,
    serviceId,
    changeService,
    requirementsState,
    requirementsReady,
    requirements,
    durationMinutes,
    setDurationMinutes: setDurationOverride,
  };
}

export type DeskCatalog = ReturnType<typeof useDeskCatalog>;
