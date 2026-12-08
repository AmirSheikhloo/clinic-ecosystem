"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useToast } from "@/components/feedback/Toast";
import { Alert } from "@/components/feedback/Alert";
import { EmptyState } from "@/components/feedback/EmptyState";
import { useSession } from "@/components/session/SessionProvider";
import { Icon } from "@/components/ui/Icon";
import { PageHeader } from "@/components/ui/PageHeader";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { buildQuery } from "@/lib/api";
import { normalizeInputDigits } from "@/lib/format/digits";
import { shiftTehranYmd, tehranDayBoundsUtc, tehranTodayYmd } from "@/lib/client";
import { METRIC_FILTER_LABELS } from "@/lib/format/operational-status";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { readWorkspaceReturn, useWorkspaceReturn } from "@/lib/workspace-return";
import { AppointmentDetailsDialog } from "@/features/appointments/AppointmentDetailsDialog";
import { useReturnedDrawer } from "@/features/appointments/use-returned-drawer";
import type { ManagementResponse } from "@/features/appointments/types";
import {
  AppointmentFinanceDrawer,
  type FinanceDrawerTarget,
} from "@/features/finance/AppointmentFinanceDrawer";
import { sanitizeTimeRangeForFilter } from "@/components/forms/TimeRangeField";
import { buildDashboardHash, parseDashboardHash } from "./dash-hash";
import { RoleDashboardDetails } from "./RoleDashboardDetails";
import { DashboardMetrics } from "./DashboardMetrics";
import { resolveDashboardAudience } from "./dashboard-role";
import { countAdvFilters, EMPTY_ADV_FILTERS, type DashboardAdvFilters } from "./filter-types";
import { buildMetricCards } from "./metric-cards";
import { quickActionsFor } from "./quick-actions";
import { resolvePatientIdsForDashboard } from "./secure-patient-search";
import { TodaySchedule } from "./TodaySchedule";
import { useOnlineBookingToasts } from "./useOnlineBookingToasts";
import { DAY_PAGE_DEFAULT, DAY_PAGE_SIZES, type OwnSchedule, type Summary } from "./types";

const POLL_MS = 30_000;

type CatalogServices = { items: Array<{ id: string; service_name: string }> };

type DashboardLocation = {
  activeFilter: string;
  pageSize: (typeof DAY_PAGE_SIZES)[number];
  offset: number;
  search: string;
  onlineReview: "all" | "unreviewed" | "reviewed";
  filtersOpen: boolean;
  adv: DashboardAdvFilters;
};

function dayPageContext(filter: string, search: string, filters: DashboardAdvFilters, limit: number, review: string) {
  return JSON.stringify([filter, search, filters, limit, review]);
}

export function DashboardView() {
  const { status, me } = useSession();
  const scope = status === "ready" && me ? JSON.stringify([
    me.tenant_id, me.account_id, [...me.permissions].sort(), [...me.governance_roles].sort(), me.dashboard_scope_revision,
  ]) : "";
  return <ScopedDashboard key={scope} scope={scope} />;
}

function ScopedDashboard({ scope: scopeKey }: { scope: string }) {
  const { can, status, me, reload: reloadSession } = useSession();
  const toast = useToast();
  const [refresh, setRefresh] = useState(0);
  const [restored] = useState(() => readWorkspaceReturn<DashboardLocation>("dashboard", me?.account_id));
  const previous = restored?.state;
  const [activeFilter, setActiveFilter] = useState<string>(() => {
    if (previous) return previous.activeFilter;
    if (typeof window === "undefined") return "today";
    return parseDashboardHash(window.location.hash).filter;
  });
  const [pageSize, setPageSize] = useState<(typeof DAY_PAGE_SIZES)[number]>(previous?.pageSize ?? DAY_PAGE_DEFAULT);
  const [offset, setOffset] = useState(previous?.offset ?? 0);
  const [search, setSearch] = useState(previous?.search ?? "");
  const [debouncedQ, setDebouncedQ] = useState(previous?.search.trim() ?? "");
  const [onlineReview, setOnlineReview] = useState<"all" | "unreviewed" | "reviewed">(() => {
    if (previous) return previous.onlineReview;
    if (typeof window === "undefined") return "all";
    return parseDashboardHash(window.location.hash).review;
  });
  const [filtersOpen, setFiltersOpen] = useState(previous?.filtersOpen ?? false);
  const [adv, setAdv] = useState<DashboardAdvFilters>(previous?.adv ?? EMPTY_ADV_FILTERS);
  const [debouncedAdv, setDebouncedAdv] = useState<DashboardAdvFilters>(previous?.adv ?? EMPTY_ADV_FILTERS);
  const [financeTarget, setFinanceTarget] = useState<FinanceDrawerTarget | null>(null);
  const [detailMode, setDetailMode] = useState<"view" | "reschedule" | "cancel" | "outcome" | "notes">("view");
  const [detailScrollTop, setDetailScrollTop] = useState<number>();
  const [correctionFocus, setCorrectionFocus] = useState(false);
  const [detailAppointmentId, setDetailAppointmentId] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return parseDashboardHash(window.location.hash).openId;
  });
  const [resolvedSearch, setResolvedSearch] = useState<{
    nameQ?: string;
    patientIds?: string[];
    empty: boolean;
    key: string;
  }>({ empty: false, key: "" });
  const today = tehranTodayYmd();
  const tomorrow = shiftTehranYmd(today, 1);
  const bounds = tehranDayBoundsUtc(today);
  const range = { start_at_utc: bounds.start, end_at_utc: bounds.end };
  const ready = status === "ready";
  const audience = resolveDashboardAudience(me?.governance_roles ?? [], can);
  const hasActiveFilters =
    activeFilter !== "today" ||
    onlineReview !== "all" ||
    Boolean(search.trim()) ||
    countAdvFilters(adv) > 0;
  useOnlineBookingToasts(ready && can(P.appointmentsList), refresh);

  useEffect(() => {
    function syncHash() {
      const { filter, openId, review } = parseDashboardHash(window.location.hash);
      if (!window.location.hash.replace(/^#/, "").startsWith("dash-")) return;
      setActiveFilter(filter);
      setOnlineReview(filter === "online" ? review : "all");
      setOffset(0);
      if (openId) {
        setDetailMode("view");
        setDetailAppointmentId(openId);
      }
    }
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQ(search.trim()), 300);
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedAdv(adv), 300);
    return () => window.clearTimeout(t);
  }, [adv]);

  const searchKey = `${debouncedQ}|${debouncedAdv.patientName}|${debouncedAdv.nationalId}|${debouncedAdv.phone}`;
  useEffect(() => {
    const ac = new AbortController();
    const t = window.setTimeout(() => {
      void (async () => {
        const result = await resolvePatientIdsForDashboard({
          quickSearch: debouncedQ || debouncedAdv.patientName,
          nationalId: debouncedAdv.nationalId,
          phone: debouncedAdv.phone,
          signal: ac.signal,
        });
        if (ac.signal.aborted) return;
        setResolvedSearch({ ...result, key: searchKey });
      })();
    }, 50);
    return () => {
      ac.abort();
      window.clearTimeout(t);
    };
  }, [searchKey, debouncedQ, debouncedAdv.patientName, debouncedAdv.nationalId, debouncedAdv.phone]);

  const timeSafe = sanitizeTimeRangeForFilter({
    from: debouncedAdv.timeFrom,
    to: debouncedAdv.timeTo,
  });
  const searchReady = resolvedSearch.key === searchKey;
  const filterDebouncing = search.trim() !== debouncedQ || adv !== debouncedAdv;
  const pageContextKey = dayPageContext(activeFilter, debouncedQ, debouncedAdv, pageSize, onlineReview);
  const [pageContextSeen, setPageContextSeen] = useState(pageContextKey);
  if (pageContextKey !== pageContextSeen) {
    setPageContextSeen(pageContextKey);
    setOffset(0);
  }

  const summary = useApiQuery<Summary>(
    ready ? `/api/v1/dashboard/summary${buildQuery(range)}` : null,
    "بارگذاری آمار داشبورد ناموفق بود",
    refresh,
  );
  const schedule = useApiQuery<OwnSchedule>(
    ready && can(P.appointmentsList) ? `/api/v1/dashboard/my-schedule${buildQuery(range)}` : null,
    "بارگذاری برنامه درمانگر ناموفق بود",
    refresh,
  );
  const management = audience.composition === "management";
  const canBook = can(P.appointmentsSchedule);
  const practitionerDashboard = !management && !canBook && schedule.data?.assigned === true;
  const financeDashboard = !management && !canBook && !can(P.appointmentsList) &&
    (can(P.financeSummary) || can(P.cashierShiftManage));
  const standalone = practitionerDashboard || financeDashboard;
  const services = useApiQuery<CatalogServices>(
    ready && can(P.catalogServicesRead) ? "/api/v1/catalog/services" : null,
    "بارگذاری خدمات ناموفق بود",
    refresh,
  );
  const day = useApiQuery<ManagementResponse & { metric?: string; total: number }>(
    ready && can(P.appointmentsList) && !practitionerDashboard && searchReady && !resolvedSearch.empty
      ? `/api/v1/dashboard/day${buildQuery({
          ...range,
          metric: activeFilter,
          q: resolvedSearch.nameQ || undefined,
          patient_id: resolvedSearch.patientIds,
          limit: pageSize,
          offset,
          online_review: activeFilter === "online" && onlineReview !== "all" ? onlineReview : undefined,
          booking_channel: debouncedAdv.channel || undefined,
          gender: debouncedAdv.gender || undefined,
          insurance: debouncedAdv.insurance || undefined,
          time_from: timeSafe.from || undefined,
          time_to: timeSafe.to || undefined,
          service_id: debouncedAdv.serviceId || undefined,
          financial_status: debouncedAdv.financialStatus || undefined,
          ops_status: debouncedAdv.opsStatus || undefined,
        })}`
      : null,
    "بارگذاری نوبت‌های امروز ناموفق بود",
    refresh,
    { keepPrevious: true, waitingForInput: ready && can(P.appointmentsList) && !searchReady },
  );

  useWorkspaceReturn("dashboard", me?.account_id, {
    activeFilter, pageSize, offset, search, onlineReview, filtersOpen, adv,
  }, restored, !!day.data && !day.stale && !day.loading && !day.refreshing);
  useReturnedDrawer({
    sourcePath: "/dashboard",
    baseReady: (!!day.data && !day.stale && !day.loading && !day.refreshing) || Boolean(day.error),
    onAppointment: (id, notes, scrollTop, focusCorrection) => {
      setCorrectionFocus(!!focusCorrection);
      setFinanceTarget(null);
      setDetailMode(notes ? "notes" : "view");
      setDetailScrollTop(scrollTop);
      setDetailAppointmentId(id);
    },
    onFinance: target => { setDetailAppointmentId(null); setFinanceTarget(target); },
  });

  const bump = useCallback(() => setRefresh((value) => value + 1), []);
  const checkScope = Boolean(me?.dashboard_scope_revision);

  useEffect(() => {
    if (!ready) return;
    let timer: number | undefined;
    const revalidate = () => {
      if (checkScope) reloadSession();
      bump();
    };
    const schedule = () => {
      if (document.visibilityState === "hidden") return;
      timer = window.setInterval(revalidate, POLL_MS);
    };
    const onVis = () => {
      if (timer) window.clearInterval(timer);
      if (document.visibilityState === "visible") {
        revalidate();
        schedule();
      }
    };
    const onFocus = () => revalidate();
    const onOnline = () => bump();
    schedule();
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    return () => {
      if (timer) window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
    };
  }, [ready, bump, checkScope, reloadSession]);

  const filterSnapshot = JSON.stringify([activeFilter, onlineReview, search, adv]);
  const resetSnapshot = JSON.stringify(["today", "all", "", EMPTY_ADV_FILTERS]);
  const currentUndo = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    if (currentUndo.current && filterSnapshot !== resetSnapshot) {
      currentUndo.current = null;
      toast.resolve("dashboard-filter-undo");
    }
  }, [filterSnapshot, resetSnapshot, toast]);
  useLayoutEffect(() => () => {
    currentUndo.current = null;
    toast.resolve("dashboard-filter-undo");
  }, [toast]);

  if (status === "loading" || (!management && !canBook && schedule.loading)) return <PageSkeleton />;
  const loading = summary.loading;
  const data = summary.data;
  const cards = buildMetricCards(audience, can, today, tomorrow, data).map((card) => ({
    ...card,
    onActivate:
      card.interactive === false
        ? undefined
        : audience.composition === "operational" && card.href.startsWith("#dash-")
          ? () => {
              const key = card.href.replace("#dash-", "");
              setActiveFilter(key);
              setOffset(0);
              const nextReview = key === "online" ? "unreviewed" : "all";
              if (key === "online") setOnlineReview(nextReview);
              else setOnlineReview("all");
              writeDashHash(key, nextReview);
            }
          : undefined,
  }));
  const actions = quickActionsFor(audience).filter((item) => item.allowed(can));
  const nothingToShow = !standalone && !loading && cards.length === 0 && actions.length === 0 && !can(P.appointmentsList);
  const dashboardTitle = management ? "داشبورد مدیریت" : practitionerDashboard ? "داشبورد درمانگر"
    : financeDashboard ? "داشبورد مالی" : "میز کار پذیرش";
  const serviceOptions = (services.data?.items ?? []).map((s) => ({ value: s.id, label: s.service_name }));

  function writeDashHash(filter: string, review: "all" | "unreviewed" | "reviewed" = "all") {
    if (typeof window === "undefined") return;
    const openId = detailAppointmentId;
    const next = buildDashboardHash(filter || "today", {
      openId: filter === activeFilter ? openId : null,
      review: filter === "online" ? review : "all",
    });
    if (window.location.hash !== next) {
      window.history.replaceState(null, "", next);
    }
  }


  function clearAll() {
    if (filterSnapshot !== resetSnapshot && scopeKey) {
      const previous = { activeFilter, onlineReview, search, adv, offset, pageSize };
      const ticket = Symbol();
      currentUndo.current = ticket;
      toast.notify("info", "فیلترها پاک شدند", {
        timedUndo: true,
        pageOrigin: true,
        dedupeKey: "dashboard-filter-undo",
        action: {
          label: "بازگردانی",
          run: () => {
            if (currentUndo.current !== ticket) return;
            currentUndo.current = null;
            setActiveFilter(previous.activeFilter);
            setOnlineReview(previous.onlineReview);
            setSearch(previous.search);
            setDebouncedQ(previous.search.trim());
            setAdv(previous.adv);
            setDebouncedAdv(previous.adv);
            const restoreOffset = pageSize === previous.pageSize ? previous.offset : 0;
            setPageContextSeen(dayPageContext(previous.activeFilter, previous.search.trim(), previous.adv, pageSize, previous.onlineReview));
            setOffset(restoreOffset);
            writeDashHash(previous.activeFilter, previous.onlineReview);
          },
        },
      });
    }
    setActiveFilter("today");
    setOnlineReview("all");
    setSearch("");
    setDebouncedQ("");
    setAdv(EMPTY_ADV_FILTERS);
    setDebouncedAdv(EMPTY_ADV_FILTERS);
    setOffset(0);
    writeDashHash("today", "all");
  }

  return (
    <main className="space-y-4" data-testid="dashboard-page" data-dashboard={practitionerDashboard ? "practitioner" : financeDashboard ? "finance" : audience.composition}>
      <PageHeader title={dashboardTitle} />

      {summary.error ? <Alert testId="dashboard-error">{summary.error.message}</Alert> : null}
      {!management && !canBook && schedule.error ? <Alert>{schedule.error.message}</Alert> : null}
      {financeDashboard && loading ? <p className="ds-hint" role="status">در حال دریافت آمار مالی…</p> : null}
      {financeDashboard && !loading && data && !data.finance && !can(P.cashierShiftManage) ? (
        <EmptyState icon="info" title="خلاصه مالی برای محدودهٔ دسترسی شما در دسترس نیست" />
      ) : null}

      {standalone ? <RoleDashboardDetails summary={data} management={false} schedule={schedule.data}
        today={today} refresh={refresh} /> : null}

      {!standalone ? <DashboardMetrics
        cards={cards}
        loading={loading}
        activeKey={activeFilter}
        onSelect={(key) => {
          if (key === "today") {
            setActiveFilter("today");
            setOnlineReview("all");
            writeDashHash("today", "all");
            return;
          }
          const next = key === activeFilter ? "today" : key;
          setActiveFilter(next);
          const nextReview = next === "online" ? "unreviewed" : "all";
          if (next !== "online") setOnlineReview("all");
          else setOnlineReview(nextReview);
          writeDashHash(next, nextReview);
        }}
      /> : null}

      {!standalone && actions.length ? (
        <section aria-label="دسترسی سریع" className="ds-quick-grid ds-quick-grid-3" data-testid="dashboard-quick-actions">
          {actions.map((item) => (
            <Link key={`${item.href}-${item.label}`} href={item.href} className="ds-card ds-quick-action ds-quick-action-row">
              <span className="ds-avatar !h-10 !w-10 !rounded-[var(--ds-radius-md)]" data-accent="action">
                <Icon name={item.icon} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold text-[var(--ds-heading)]">{item.label}</span>
                <span className="block truncate text-xs text-[var(--ds-text-muted)]">{item.hint}</span>
              </span>
              <Icon name="chevronLeft" className="text-[var(--ds-text-muted)]" aria-hidden="true" />
            </Link>
          ))}
        </section>
      ) : null}



      {can(P.appointmentsList) && !practitionerDashboard ? (
        <TodaySchedule
          today={today}
          query={
            searchReady && resolvedSearch.empty
              ? { ...day, data: { items: [], total: 0 }, error: null, loading: false, refreshing: false, stale: false }
              : day
          }
          can={can}
          filterKey={activeFilter}
          filterLabel={METRIC_FILTER_LABELS[activeFilter] || "نوبت‌های امروز"}
          search={search}
          onSearchChange={(value) => setSearch(normalizeInputDigits(value))}
          pageSize={pageSize}
          onPageSizeChange={(size) => setPageSize(size as (typeof DAY_PAGE_SIZES)[number])}
          offset={offset}
          onOffsetChange={setOffset}
          filtersPending={filterDebouncing || !searchReady}
          onOpenFinance={(target) => {
            setDetailAppointmentId(null);
            setFinanceTarget(target);
          }}
          onOpenAppointment={(id, mode = "view") => {
            setDetailScrollTop(undefined);
            setCorrectionFocus(false);
            setDetailMode(mode);
            setDetailAppointmentId(id);
          }}
          filtersOpen={filtersOpen}
          onToggleFilters={() => setFiltersOpen((v) => !v)}
          hasActiveFilters={hasActiveFilters}
          onClearAll={clearAll}
          adv={adv}
          onAdvChange={setAdv}
          onlineReview={onlineReview}
          onOnlineReviewChange={(v) => {
            setOnlineReview(v);
            if (activeFilter === "online") writeDashHash("online", v);
          }}
          services={serviceOptions}
          onMutated={bump}
        />
      ) : null}

      {nothingToShow ? (
        <EmptyState icon="info" title="برای حساب شما شاخصی قابل نمایش نیست" description="مجوزهای لازم برای مشاهدهٔ آمار تخصیص داده نشده است." />
      ) : null}

      <AppointmentFinanceDrawer target={financeTarget} onClose={() => setFinanceTarget(null)} onChanged={bump} onOpenAppointment={(id) => { setFinanceTarget(null); setDetailMode("view"); setDetailAppointmentId(id); }} />
      {detailAppointmentId ? (
        <AppointmentDetailsDialog
          key={`${detailAppointmentId}:${detailMode}`}
          initialMode={detailMode}
          restoreScrollTop={detailScrollTop}
          restoreCorrectionFocus={correctionFocus}
          appointmentId={detailAppointmentId}
          onClose={() => {
            setDetailAppointmentId(null);
            setDetailScrollTop(undefined);
            setCorrectionFocus(false);
            // Drop open= from hash so refresh does not reopen the same drawer.
            const raw = window.location.hash.replace(/^#/, "");
            if (raw.startsWith("dash-") && raw.includes("open=")) {
              const { filter, review } = parseDashboardHash(window.location.hash);
              window.history.replaceState(
                null,
                "",
                buildDashboardHash(filter, { review: filter === "online" ? review : "all" }),
              );
            }
          }}
          onChanged={bump}
          onOpenFinance={(target) => {
            setDetailAppointmentId(null);
            setFinanceTarget(target);
          }}
        />
      ) : null}
      {!standalone ? <RoleDashboardDetails summary={data} management={management} schedule={schedule.data}
        today={today} refresh={refresh} /> : null}
    </main>
  );
}
