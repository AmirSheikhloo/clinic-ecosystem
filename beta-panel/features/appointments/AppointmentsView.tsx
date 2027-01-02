"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AccessDenied } from "@/components/feedback/AccessDenied";
import { Alert } from "@/components/feedback/Alert";
import { EmptyState } from "@/components/feedback/EmptyState";
import { QueryBoundary } from "@/components/feedback/QueryBoundary";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { useSession } from "@/components/session/SessionProvider";
import { buildQuery } from "@/lib/api";
import { rangeBoundsUtc, visibleRange, type CalendarView } from "@/lib/calendar/jalali-grid";
import { shiftTehranYmd, tehranTodayYmd } from "@/lib/client";
import { parseUuidQueryParam } from "@/lib/deep-links";
import { bookingChannelLabel, capacityPoolLabel } from "@/lib/format/status";
import { P } from "@/lib/permissions";
import { CATALOG_CACHE_MS } from "@/lib/query-cache";
import { useApiQuery } from "@/lib/use-api-query";
import {
  AppointmentFinanceDrawer,
  type FinanceDrawerTarget,
} from "@/features/finance/AppointmentFinanceDrawer";
import { AppointmentDetailsDialog } from "./AppointmentDetailsDialog";
import { useReturnedDrawer } from "./use-returned-drawer";
import { readWorkspaceDrawer, readWorkspaceReturn, startWorkspaceReturn, useWorkspaceReturn, workspaceReturnHref } from "@/lib/workspace-return";
import { AppointmentListView } from "./AppointmentListView";
import { AppointmentTable } from "./AppointmentTable";
import { groupByTehranDay, rangeDays, sortAppointments } from "./calendar-model";
import { CalendarToolbar, type CalendarFilters, type Option } from "./CalendarToolbar";
import { DayTimeline } from "./DayTimeline";
import {
  BOOKING_CHANNEL_FILTERS,
  CAPACITY_POOL_FILTERS,
} from "./list-filters";
import { MonthView } from "./MonthView";
import { WeekView } from "./WeekView";
import {
  CALENDAR_LIMIT,
  CALENDAR_STATUSES,
  type CalendarResponse,
  type SortKey,
  type WorkspaceMode,
} from "./types";

function parseChannelParam(value: string | null): string {
  return value && (BOOKING_CHANNEL_FILTERS as readonly string[]).includes(value) ? value : "";
}

function parsePoolParam(value: string | null): string {
  return value && (CAPACITY_POOL_FILTERS as readonly string[]).includes(value) ? value : "";
}

type ServiceDto = { id: string; service_name: string };
type ResourceDto = { id: string; resource_name: string };

function parseMode(value: string | null): WorkspaceMode {
  if (value === "day" || value === "week" || value === "month" || value === "list") return value;
  return "list";
}

function parseDateParam(value: string | null): string {
  const today = tehranTodayYmd();
  if (!value) return today;
  if (value === "today") return today;
  if (value === "tomorrow") return shiftTehranYmd(today, 1);
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return today;
}

export function AppointmentsView() {
  const { can, status, me } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const requestedDate = params.get("date");
  const requestedView = params.get("view");
  const requestedStatus = params.get("status") ?? "";
  const requestedService = params.get("service");
  const requestedResource = params.get("resource");
  const requestedChannel = params.get("channel");
  const requestedPool = params.get("pool");
  const requestedPatient = params.get("patient");
  const requestedOpen = params.get("open");
  const urlKey = `${requestedView ?? ""}|${requestedDate ?? ""}|${requestedStatus}|${requestedService ?? ""}|${requestedResource ?? ""}|${requestedChannel ?? ""}|${requestedPool ?? ""}|${requestedPatient ?? ""}|${requestedOpen ?? ""}`;
  const [mode, setMode] = useState<WorkspaceMode>(() => parseMode(requestedView));
  const [anchor, setAnchor] = useState(() => parseDateParam(requestedDate));
  const [filters, setFilters] = useState<CalendarFilters>({
    serviceId: parseUuidQueryParam(requestedService) ?? "",
    resourceId: parseUuidQueryParam(requestedResource) ?? "",
    status: (CALENDAR_STATUSES as readonly string[]).includes(requestedStatus) ? requestedStatus : "",
  });
  const [listChannel, setListChannel] = useState(() => parseChannelParam(requestedChannel));
  const [listPool, setListPool] = useState(() => parsePoolParam(requestedPool));
  const [listPatientId, setListPatientId] = useState(() => parseUuidQueryParam(requestedPatient) ?? "");
  const [seenUrlKey, setSeenUrlKey] = useState(urlKey);
  const [calendarReturn] = useState(() => readWorkspaceReturn<{ sortKey: SortKey }>("appointment-calendar", me?.account_id));
  const [sortKey, setSortKey] = useState<SortKey>(calendarReturn?.state.sortKey ?? "time");
  const [openId, setOpenId] = useState<string | null>(() =>
    parseUuidQueryParam(requestedOpen),
  );
  const [drawerMode, setDrawerMode] = useState<"view" | "notes">(() => {
    const saved = readWorkspaceDrawer(me?.account_id, "/appointments");
    return saved?.drawer.kind === "appointment" && saved.drawer.notes ? "notes" : "view";
  });
  const [drawerScrollTop, setDrawerScrollTop] = useState<number>();
  const [correctionFocus, setCorrectionFocus] = useState(false);
  if (seenUrlKey !== urlKey) {
    setSeenUrlKey(urlKey);
    setMode(parseMode(requestedView));
    setAnchor(parseDateParam(requestedDate));
    setFilters({
      serviceId: parseUuidQueryParam(requestedService) ?? "",
      resourceId: parseUuidQueryParam(requestedResource) ?? "",
      status: (CALENDAR_STATUSES as readonly string[]).includes(requestedStatus) ? requestedStatus : "",
    });
    setListChannel(parseChannelParam(requestedChannel));
    setListPool(parsePoolParam(requestedPool));
    setListPatientId(parseUuidQueryParam(requestedPatient) ?? "");
    setOpenId(parseUuidQueryParam(requestedOpen));
  }
  const [refresh, setRefresh] = useState(0);
  const [listTotal, setListTotal] = useState<number | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [financeTarget, setFinanceTarget] = useState<FinanceDrawerTarget | null>(null);

  useEffect(() => {
    const next = new URLSearchParams();
    next.set("view", mode);
    next.set("date", anchor);
    if (filters.status) next.set("status", filters.status);
    if (filters.serviceId) next.set("service", filters.serviceId);
    if (filters.resourceId) next.set("resource", filters.resourceId);
    if (listChannel) next.set("channel", listChannel);
    if (listPool) next.set("pool", listPool);
    if (listPatientId) next.set("patient", listPatientId);
    if (openId) next.set("open", openId);
    const qs = next.toString();
    const current = params.toString();
    if (qs !== current) {
      router.replace(`/appointments?${qs}`, { scroll: false });
    }
  }, [
    mode,
    anchor,
    filters.status,
    filters.serviceId,
    filters.resourceId,
    listChannel,
    listPool,
    listPatientId,
    openId,
    router,
    params,
  ]);
  const allowed = can(P.appointmentsList);
  const returnHref = workspaceReturnHref(me?.account_id);
  const calendarMode = mode !== "list";

  const range = useMemo(
    () => (calendarMode ? visibleRange(mode as CalendarView, anchor) : null),
    [calendarMode, mode, anchor],
  );
  const path = useMemo(() => {
    if (!range) return null;
    const { start, end } = rangeBoundsUtc(range);
    return `/api/v1/appointments/calendar${buildQuery({
      start_at_utc: start,
      end_at_utc: end,
      service_id: filters.serviceId,
      resource_id: filters.resourceId,
      status: filters.status,
      booking_channel: listChannel || undefined,
      capacity_pool: listPool || undefined,
      limit: CALENDAR_LIMIT,
    })}`;
  }, [range, filters, listChannel, listPool]);

  const calendar = useApiQuery<CalendarResponse>(
    allowed && calendarMode && path ? path : null,
    "بارگذاری نوبت‌ها ناموفق بود",
    refresh,
  );
  useWorkspaceReturn("appointment-calendar", me?.account_id, { sortKey }, calendarReturn,
    calendarMode && !calendar.loading && Boolean(calendar.data));
  useReturnedDrawer({
    sourcePath: "/appointments",
    baseReady: calendarMode ? !calendar.loading && Boolean(calendar.data || calendar.error)
      : !listLoading && listTotal !== null,
    onAppointment: (id, notes, scrollTop, focusCorrection) => {
      setCorrectionFocus(!!focusCorrection);
      setFinanceTarget(null);
      setDrawerMode(notes ? "notes" : "view");
      setDrawerScrollTop(scrollTop);
      setOpenId(id);
    },
    onFinance: target => { setOpenId(null); setFinanceTarget(target); },
  });
  const services = useApiQuery<{ items: ServiceDto[] }>(
    allowed && can(P.catalogServicesRead) ? "/api/catalog/services" : null,
    undefined,
    0,
    { cacheMs: CATALOG_CACHE_MS },
  );
  const resources = useApiQuery<{ items: ResourceDto[] }>(
    allowed && can(P.resourcesRead) ? "/api/catalog/resources" : null,
    undefined,
    0,
    { cacheMs: CATALOG_CACHE_MS },
  );

  const items = calendar.data?.items;
  const groups = useMemo(() => groupByTehranDay(items ?? []), [items]);
  const dayItems = useMemo(() => sortAppointments(items ?? [], sortKey), [items, sortKey]);
  const serviceOptions: Option[] = (services.data?.items ?? []).map((s) => ({ id: s.id, label: s.service_name }));
  const resourceOptions: Option[] = (resources.data?.items ?? []).map((r) => ({ id: r.id, label: r.resource_name }));
  const canOpen = can(P.appointmentsDetails);
  const open = (item: { appointment_id: string }) => {
    setDrawerMode("view");
    setDrawerScrollTop(undefined);
    setCorrectionFocus(false);
    setOpenId(item.appointment_id);
  };
  const onListTotal = useCallback((total: number | null) => setListTotal(total), []);
  const onListLoading = useCallback((loading: boolean) => setListLoading(loading), []);
  const listStatus = (CALENDAR_STATUSES as readonly string[]).includes(requestedStatus) ? requestedStatus : "";

  if (status === "loading") return <PageSkeleton />;
  if (!allowed) return <AccessDenied what="مشاهدهٔ نوبت‌ها" />;

  return (
    <main className="space-y-5" data-testid="appointments-page">
      {params.get("from")==="desk"&&<a href="/desk" className="ds-btn ds-btn-navigation desk-return" onClick={e=>{if(history.length===1){e.preventDefault();window.close();}}}>بازگشت به میز پذیرش</a>}
      {returnHref ? <Link className="ds-btn ds-btn-navigation" scroll={false} href={returnHref}
        onClick={()=>startWorkspaceReturn(me?.account_id)}>بازگشت به نمای قبلی</Link> : null}
      <CalendarToolbar
        mode={mode}
        onModeChange={setMode}
        anchor={anchor}
        onAnchorChange={setAnchor}
        count={
          mode === "list"
            ? listTotal
            : calendar.data?.aggregates?.total ?? (items ? items.length : null)
        }
        aggregates={mode === "list" ? null : calendar.data?.aggregates ?? null}
        loading={mode === "list" ? listLoading : calendar.loading}
        onRefresh={() => setRefresh((v) => v + 1)}
        filters={filters}
        onFiltersChange={setFilters}
        services={serviceOptions}
        resources={resourceOptions}
        sortKey={sortKey}
        onSortKeyChange={setSortKey}
      />
      {calendarMode && (listChannel || listPool) ? (
        <Alert tone="info" testId="calendar-channel-pool-hint">
          تقویم با فیلتر{" "}
          {[listChannel ? bookingChannelLabel(listChannel) : null, listPool ? capacityPoolLabel(listPool) : null]
            .filter(Boolean)
            .join(" / ")}{" "}
          هم‌خوان با فهرست است. برای تغییر فیلتر به نمای فهرست بروید یا{" "}
          <button
            type="button"
            className="underline"
            onClick={() => {
              setListChannel("");
              setListPool("");
            }}
          >
            فیلتر کانال/ظرفیت را بردارید
          </button>
          .
        </Alert>
      ) : null}
      {mode === "list" ? (
        <AppointmentListView
          dateYmd={anchor}
          onDateChange={setAnchor}
          initialStatus={listStatus || filters.status}
          onStatusChange={(status) => setFilters((current) => ({ ...current, status }))}
          initialServiceId={filters.serviceId}
          onServiceChange={(serviceId) => setFilters((current) => ({ ...current, serviceId }))}
          initialResourceId={filters.resourceId}
          onResourceChange={(resourceId) => setFilters((current) => ({ ...current, resourceId }))}
          initialBookingChannel={listChannel}
          onBookingChannelChange={setListChannel}
          initialCapacityPool={listPool}
          onCapacityPoolChange={setListPool}
          patientProfileId={listPatientId}
          onClearPatientFilter={() => setListPatientId("")}
          services={serviceOptions}
          resources={resourceOptions}
          canOpen={canOpen}
          onOpen={open}
          onOpenNotes={item => {
            setDrawerMode("notes");
            setDrawerScrollTop(undefined);
            setCorrectionFocus(false);
            setOpenId(item.appointment_id);
          }}
          refreshKey={refresh}
          onTotalChange={onListTotal}
          onLoadingChange={onListLoading}
          canFinance={can(P.financeInvoiceView)}
          onOpenFinance={(row) => {
            setOpenId(null);
            setFinanceTarget({
              appointmentId: row.appointment_id,
              patientId: row.patient_profile_id,
              patientName: `${row.patient_first_name} ${row.patient_last_name}`,
              serviceName: row.service_name,
            });
          }}
        />
      ) : (
        <QueryBoundary loading={calendar.loading && !calendar.data} error={calendar.error} deniedWhat="مشاهدهٔ نوبت‌ها" onRetry={calendar.reload}>
          {calendar.data?.truncated && (
            <Alert tone="danger" testId="calendar-truncated">
              تعداد نوبت‌ها از سقف نمایش ({CALENDAR_LIMIT}) بیشتر است؛ بازهٔ زمانی یا فیلترها را محدودتر کنید.
            </Alert>
          )}
          {calendar.data && mode === "day" && (
            dayItems.length === 0 ? (
              <EmptyState
                icon="calendar"
                title="نوبتی برای این تاریخ ثبت نشده است"
                description="فیلترها را بررسی کنید یا از میز پذیرش نوبت دستی ثبت کنید."
                action={<Link href="/desk" className="ds-btn ds-btn-primary">رفتن به میز پذیرش</Link>}
              />
            ) : (
              <>
                <AppointmentTable items={dayItems} onOpen={canOpen ? open : null} />
                <DayTimeline items={dayItems} dateYmd={anchor} onOpen={canOpen ? open : null} />
              </>
            )
          )}
          {calendar.data && mode === "week" && range && (
            <WeekView days={rangeDays(range)} groups={groups} todayYmd={tehranTodayYmd()} onOpen={canOpen ? open : null} />
          )}
          {calendar.data && mode === "month" && range && (
            <MonthView
              range={range}
              anchor={anchor}
              groups={groups}
              dayCounts={
                calendar.data.aggregates
                  ? Object.fromEntries(
                      calendar.data.aggregates.by_day.map((d) => [d.date, d.count]),
                    )
                  : undefined
              }
              todayYmd={tehranTodayYmd()}
              onOpen={canOpen ? open : null}
              onPickDay={(ymd) => {
                setAnchor(ymd);
                setMode("day");
              }}
            />
          )}
        </QueryBoundary>
      )}
      {openId && (
        <AppointmentDetailsDialog
          key={`${me?.account_id}:${me?.dashboard_scope_revision}:${openId}:${drawerMode}`}
          appointmentId={openId}
          initialMode={drawerMode}
          restoreScrollTop={drawerScrollTop}
          restoreCorrectionFocus={correctionFocus}
          onClose={() => {
            setOpenId(null);
            setDrawerMode("view");
            setDrawerScrollTop(undefined);
            setCorrectionFocus(false);
          }}
          onChanged={() => setRefresh((v) => v + 1)}
          onOpenFinance={(target) => {
            setOpenId(null);
            setFinanceTarget(target);
          }}
        />
      )}
      <AppointmentFinanceDrawer
        target={financeTarget}
        onClose={() => setFinanceTarget(null)}
        onOpenAppointment={(id) => { setFinanceTarget(null); setOpenId(id); }}
        onChanged={() => setRefresh((v) => v + 1)}
      />
    </main>
  );
}
