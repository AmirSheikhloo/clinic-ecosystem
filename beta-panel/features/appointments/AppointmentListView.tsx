"use client";
import {CourseLabel} from "@/features/courses/CourseLabel";

import { useEffect, useMemo, useState } from "react";
import { useSession } from "@/components/session/SessionProvider";
import { readWorkspaceReturn, useWorkspaceReturn } from "@/lib/workspace-return";
import { AppointmentNoteMarker } from "./AppointmentNoteMarker";
import Link from "next/link";
import { EmptyState } from "@/components/feedback/EmptyState";
import { QueryBoundary } from "@/components/feedback/QueryBoundary";
import { JalaliDateField } from "@/components/forms/jalali/JalaliDateField";
import { SearchField } from "@/components/forms/SearchField";
import { SegmentedControl } from "@/components/forms/SegmentedControl";
import { SelectField } from "@/components/forms/SelectField";
import { DataTable } from "@/components/tables/DataTable";
import { Button } from "@/components/ui/Button";
import { Pagination } from "@/components/ui/Pagination";
import { FinancialStatusCell } from "@/components/dashboard/FinancialStatusCell";
import { OperationalStatusBadge } from "@/components/dashboard/OperationalStatusBadge";
import { paymentMethodFa } from "@/lib/format/operational-status";
import { buildQuery } from "@/lib/api";
import { formatTehran, shiftTehranYmd, tehranDayBoundsUtc, tehranTodayYmd } from "@/lib/client";
import { normalizeInputDigits } from "@/lib/format/digits";
import { formatTehranTime } from "@/lib/format/jalali";
import {
  appointmentStatusLabel,
  bookingChannelLabel,
  capacityPoolLabel,
} from "@/lib/format/status";
import { clampOffset } from "@/lib/pagination";
import { useApiQuery } from "@/lib/use-api-query";
import { useDebouncedValue } from "@/lib/use-debounced";
import type { Option } from "./CalendarToolbar";
import { BulkAppointmentOps } from "./BulkAppointmentOps";
import {
  BOOKING_CHANNEL_FILTERS,
  CAPACITY_POOL_FILTERS,
  isTerminalAppointmentStatus,
} from "./list-filters";
import {
  CALENDAR_STATUSES,
  LIST_PAGE_SIZES,
  type CalendarItem,
  type ManagementResponse,
  type SortKey,
} from "./types";

type DatePreset = "today" | "tomorrow" | "custom";

type Props = {
  dateYmd: string;
  onDateChange: (ymd: string) => void;
  initialStatus: string;
  onStatusChange?: (status: string) => void;
  initialServiceId?: string;
  onServiceChange?: (serviceId: string) => void;
  initialResourceId?: string;
  onResourceChange?: (resourceId: string) => void;
  initialBookingChannel?: string;
  onBookingChannelChange?: (channel: string) => void;
  initialCapacityPool?: string;
  onCapacityPoolChange?: (pool: string) => void;
  patientProfileId?: string;
  onClearPatientFilter?: () => void;
  services: Option[];
  resources: Option[];
  canOpen: boolean;
  onOpen: (item: CalendarItem) => void;
  onOpenNotes: (item: CalendarItem) => void;
  refreshKey: number;
  onTotalChange: (total: number | null) => void;
  onLoadingChange: (loading: boolean) => void;
  onOpenFinance?: (item: CalendarItem) => void;
  canFinance?: boolean;
};

const DATE_PRESETS = [
  { value: "today", label: "امروز" },
  { value: "tomorrow", label: "فردا" },
  { value: "custom", label: "سفارشی" },
] as const;

function resolvePreset(ymd: string, today: string): DatePreset {
  if (ymd === today) return "today";
  if (ymd === shiftTehranYmd(today, 1)) return "tomorrow";
  return "custom";
}

export function AppointmentListView(props: Props) {
  // Keep previous results only inside one patient-filter context.
  return <AppointmentListContent key={props.patientProfileId || "all"} {...props} />;
}

type AppointmentListLocation = {
  forceCustom: boolean;
  sort: SortKey;
  limit: (typeof LIST_PAGE_SIZES)[number];
  offset: number;
  qDraft: string;
};

function AppointmentListContent({
  dateYmd,
  onDateChange,
  initialStatus,
  onStatusChange,
  initialServiceId = "",
  onServiceChange,
  initialResourceId = "",
  onResourceChange,
  initialBookingChannel = "",
  onBookingChannelChange,
  initialCapacityPool = "",
  onCapacityPoolChange,
  patientProfileId = "",
  onClearPatientFilter,
  services,
  resources,
  canOpen,
  onOpen,
  onOpenNotes,
  refreshKey,
  onTotalChange,
  onLoadingChange,
  onOpenFinance,
  canFinance,
}: Props) {
  const { me } = useSession();
  const [restored] = useState(() => readWorkspaceReturn<AppointmentListLocation>("appointment-list", me?.account_id));
  const previous = restored?.state;
  const today = tehranTodayYmd();
  const [forceCustom, setForceCustom] = useState(previous?.forceCustom ?? false);
  const preset: DatePreset = forceCustom ? "custom" : resolvePreset(dateYmd, today);
  const [status, setStatus] = useState(initialStatus);
  const [serviceId, setServiceId] = useState(initialServiceId);
  const [resourceId, setResourceId] = useState(initialResourceId);
  const [bookingChannel, setBookingChannel] = useState(initialBookingChannel);
  const [capacityPool, setCapacityPool] = useState(initialCapacityPool);
  const [sort, setSort] = useState<SortKey>(previous?.sort ?? "time");
  const [limit, setLimit] = useState<(typeof LIST_PAGE_SIZES)[number]>(previous?.limit ?? 50);
  const [offset, setOffset] = useState(previous?.offset ?? 0);
  const [qDraft, setQDraft] = useState(previous?.qDraft ?? "");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [opsTick, setOpsTick] = useState(0);
  const q = useDebouncedValue(qDraft.trim(), 350);

  // Synchronize URL-driven filters before issuing a request with an old offset.
  const [seenFilters, setSeenFilters] = useState({
    initialStatus, initialServiceId, initialResourceId, initialBookingChannel,
    initialCapacityPool, patientProfileId, dateYmd, today,
  });
  if (
    seenFilters.initialStatus !== initialStatus ||
    seenFilters.initialServiceId !== initialServiceId ||
    seenFilters.initialResourceId !== initialResourceId ||
    seenFilters.initialBookingChannel !== initialBookingChannel ||
    seenFilters.initialCapacityPool !== initialCapacityPool ||
    seenFilters.patientProfileId !== patientProfileId ||
    seenFilters.dateYmd !== dateYmd ||
    seenFilters.today !== today
  ) {
    if (seenFilters.initialStatus !== initialStatus) setStatus(initialStatus);
    if (seenFilters.initialServiceId !== initialServiceId) setServiceId(initialServiceId);
    if (seenFilters.initialResourceId !== initialResourceId) setResourceId(initialResourceId);
    if (seenFilters.initialBookingChannel !== initialBookingChannel) setBookingChannel(initialBookingChannel);
    if (seenFilters.initialCapacityPool !== initialCapacityPool) setCapacityPool(initialCapacityPool);
    if ((seenFilters.dateYmd !== dateYmd || seenFilters.today !== today) && resolvePreset(dateYmd, today) !== "custom") {
      setForceCustom(false);
    }
    setSeenFilters({ initialStatus, initialServiceId, initialResourceId, initialBookingChannel, initialCapacityPool, patientProfileId, dateYmd, today });
    setOffset(0);
    setSelectedIds([]);
  }

  function applyStatus(next: string) {
    setStatus(next);
    setOffset(0);
    onStatusChange?.(next);
  }

  function applyService(next: string) {
    setServiceId(next);
    setOffset(0);
    onServiceChange?.(next);
  }

  function applyResource(next: string) {
    setResourceId(next);
    setOffset(0);
    onResourceChange?.(next);
  }

  function applyBookingChannel(next: string) {
    setBookingChannel(next);
    setOffset(0);
    onBookingChannelChange?.(next);
  }

  function applyCapacityPool(next: string) {
    setCapacityPool(next);
    setOffset(0);
    onCapacityPoolChange?.(next);
  }

  const bounds = tehranDayBoundsUtc(dateYmd);
  const path = useMemo(
    () =>
      `/api/v1/appointments/management${buildQuery({
        start_at_utc: bounds.start,
        end_at_utc: bounds.end,
        service_id: serviceId,
        resource_id: resourceId,
        patient_profile_id: patientProfileId,
        status,
        booking_channel: bookingChannel,
        capacity_pool: capacityPool,
        q,
        sort,
        limit,
        offset,
      })}`,
    [
      bounds.start,
      bounds.end,
      serviceId,
      resourceId,
      patientProfileId,
      status,
      bookingChannel,
      capacityPool,
      q,
      sort,
      limit,
      offset,
    ],
  );

  // Drop stale bulk selection before rendering a changed list query.
  const [seenPath, setSeenPath] = useState(path);
  if (seenPath !== path) {
    setSeenPath(path);
    setSelectedIds([]);
  }

  const query = useApiQuery<ManagementResponse>(
    path,
    "بارگذاری فهرست نوبت‌ها ناموفق بود",
    refreshKey + opsTick,
    {
      keepPrevious: true,
    },
  );

  useWorkspaceReturn("appointment-list", me?.account_id, { forceCustom, sort, limit, offset, qDraft },
    restored, !!query.data && !query.stale && !query.loading && !query.refreshing);

  useEffect(() => {
    onTotalChange(query.data?.total ?? null);
  }, [query.data?.total, onTotalChange]);

  useEffect(() => {
    onLoadingChange(query.loading || query.refreshing);
  }, [query.loading, query.refreshing, onLoadingChange]);

  function onPresetChange(next: DatePreset) {
    if (next === "today") {
      setForceCustom(false);
      onDateChange(today);
    } else if (next === "tomorrow") {
      setForceCustom(false);
      onDateChange(shiftTehranYmd(today, 1));
    } else {
      setForceCustom(true);
    }
  }

  const data = query.data;
  const safeOffset = data ? clampOffset(data.total, limit, offset) : offset;
  const displayItems = data?.items ?? [];
  const filtered = !!(
    serviceId ||
    resourceId ||
    status ||
    bookingChannel ||
    capacityPool ||
    patientProfileId ||
    qDraft.trim() ||
    preset !== "today"
  );

  return (
    <section className="space-y-4" aria-label="فهرست نوبت‌ها" data-testid="appointments-list">
      <div className="ds-card ds-filter-grid p-3">
        <SegmentedControl label="بازه تاریخ" value={preset} options={DATE_PRESETS} onChange={onPresetChange} testId="list-date-preset" />
        {preset === "custom" ? (
          <div className="w-44">
            <JalaliDateField
              label="تاریخ"
              value={dateYmd}
              onChange={(ymd) => {
                if (!ymd) return;
                setForceCustom(true);
                onDateChange(ymd);
              }}
              testId="list-date"
            />
          </div>
        ) : null}
        <div className="ds-filter-wide">
          <SearchField
            label="جستجو"
            value={qDraft}
            onValueChange={(value) => {
              setQDraft(normalizeInputDigits(value));
              setOffset(0);
            }}
            busy={query.refreshing}
            placeholder="نام بیمار…"
            data-testid="list-search"
          />
        </div>
        <SelectField label="خدمت" value={serviceId} data-testid="filter-service" onChange={(e) => applyService(e.target.value)}>
          <option value="">همه خدمت‌ها</option>
          {services.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </SelectField>
        <SelectField label="منبع" value={resourceId} data-testid="filter-resource" onChange={(e) => applyResource(e.target.value)}>
          <option value="">همه منابع</option>
          {resources.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </SelectField>
        <SelectField label="وضعیت" value={status} data-testid="filter-status" onChange={(e) => applyStatus(e.target.value)}>
          <option value="">همه وضعیت‌ها</option>
          {CALENDAR_STATUSES.map((s) => <option key={s} value={s}>{appointmentStatusLabel(s)}</option>)}
        </SelectField>
        <SelectField
          label="کانال"
          value={bookingChannel}
          data-testid="filter-booking-channel"
          onChange={(e) => applyBookingChannel(e.target.value)}
        >
          <option value="">همه کانال‌ها</option>
          {BOOKING_CHANNEL_FILTERS.map((c) => (
            <option key={c} value={c}>
              {bookingChannelLabel(c)}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="ظرفیت"
          value={capacityPool}
          data-testid="filter-capacity-pool"
          onChange={(e) => applyCapacityPool(e.target.value)}
        >
          <option value="">همه ظرفیت‌ها</option>
          {CAPACITY_POOL_FILTERS.map((p) => (
            <option key={p} value={p}>
              {capacityPoolLabel(p)}
            </option>
          ))}
        </SelectField>
        <SelectField label="مرتب‌سازی" value={sort} data-testid="list-sort" onChange={(e) => { setSort(e.target.value as SortKey); setOffset(0); }}>
          <option value="time">زمان</option><option value="patient">بیمار</option><option value="service">خدمت</option>
        </SelectField>
        <SelectField label="تعداد در هر صفحه" value={String(limit)} data-testid="list-limit" onChange={(e) => { setLimit(Number(e.target.value) as (typeof LIST_PAGE_SIZES)[number]); setOffset(0); }}>
          {LIST_PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
        </SelectField>
        <Button
          variant="subtle"
          icon="close"
          disabled={!filtered}
          onClick={() => {
            applyService("");
            applyResource("");
            applyStatus("");
            applyBookingChannel("");
            applyCapacityPool("");
            onClearPatientFilter?.();
            setQDraft("");
            setSort("time");
            setForceCustom(false);
            onDateChange(today);
          }}
          data-testid="filters-clear"
        >
          پاک‌کردن فیلترها
        </Button>
      </div>

      {patientProfileId ? (
        <p className="ds-hint text-sm" data-testid="list-patient-filter">
          فهرست محدود به بیمار انتخاب‌شده از پرونده است.{" "}
          {onClearPatientFilter ? (
            <button type="button" className="underline" onClick={onClearPatientFilter}>
              پاک کردن فیلتر بیمار
            </button>
          ) : null}
        </p>
      ) : null}

      <BulkAppointmentOps
        items={displayItems}
        selectedIds={selectedIds}
        onSelectionChange={setSelectedIds}
        onChanged={() => setOpsTick((v) => v + 1)}
      />

      <QueryBoundary loading={query.loading && !query.data} error={query.error} deniedWhat="مشاهدهٔ نوبت‌ها" onRetry={query.reload}>
        {data ? (
          <>
            <DataTable
              rows={displayItems}
              rowKey={(row) => row.appointment_id}
              rowTestId="appointment-row"
              busy={query.refreshing || query.stale}
              minWidth={canFinance ? "60rem" : "49rem"}
              empty={
                <EmptyState
                  icon="calendar"
                  title="نوبتی با این فیلترها یافت نشد"
                  description="تاریخ یا فیلترها را تغییر دهید، یا از میز پذیرش نوبت ثبت کنید."
                  action={<Link href="/desk" className="ds-btn ds-btn-primary">رفتن به میز پذیرش</Link>}
                />
              }
              columns={[
                {
                  key: "select",
                  header: "انتخاب",
                  width: "3.25rem",
                  cell: (row) => {
                    const terminal = isTerminalAppointmentStatus(row.status);
                    return (
                      <input
                        type="checkbox"
                        className="ds-check"
                        checked={selectedIds.includes(row.appointment_id)}
                        disabled={terminal}
                        data-testid="appointment-select"
                        aria-label={
                          terminal
                            ? `نوبت نهایی‌شده ${row.patient_first_name} ${row.patient_last_name}`
                            : `انتخاب نوبت ${row.patient_first_name} ${row.patient_last_name}`
                        }
                        onChange={(e) => {
                          if (terminal) return;
                          setSelectedIds((prev) =>
                            e.target.checked
                              ? [...prev, row.appointment_id]
                              : prev.filter((id) => id !== row.appointment_id),
                          );
                        }}
                      />
                    );
                  },
                },
                {
                  key: "time", header: "زمان", width: "7.25rem", className: "tabular-nums whitespace-nowrap",
                  cell: (row) => (
                    <span title={formatTehran(row.scheduled_start_at_utc)}>
                      {formatTehranTime(row.scheduled_start_at_utc)} – {formatTehranTime(row.scheduled_end_at_utc)}
                    </span>
                  ),
                },
                { key: "patient", header: "بیمار", className: "font-medium", cell: (row) => (
                  <span>{`${row.patient_first_name} ${row.patient_last_name}`}</span>
                ) },
                { key: "service", header: "خدمت", cell: (row) => <>{row.service_name}<CourseLabel item={row}/></> },
                {
                  key: "status",
                  header: "وضعیت",
                  width: "8rem",
                  // Terminal (and all) rows use a read-only badge — no ordinary status dropdown in the list.
                  cell: (row) => (
                    <span className="inline-flex items-center gap-1">
                      <OperationalStatusBadge appointmentId={row.appointment_id} status={row.status} />
                      <span className="ds-appointment-note-slot">
                        {row.has_operational_notes && canOpen ? <AppointmentNoteMarker onOpen={() => onOpenNotes(row)} /> : null}
                      </span>
                    </span>
                  ),
                },
                { key: "channel", header: "کانال", width: "6.5rem", cell: (row) => bookingChannelLabel(row.booking_channel) },
                ...(canFinance && displayItems.some(row => row.financial_status_code) ? [{
                  key: "finance", header: "وضعیت مالی", width: "10.5rem", className: "text-center",
                  cell: (row: CalendarItem) => (
                    <FinancialStatusCell code={row.financial_status_code} draftEligible={row.finance_draft_eligible} outstandingIrr={row.outstanding_irr}
                      paymentMethodLabel={row.payment_method ? paymentMethodFa(row.payment_method) : undefined}
                      pendingRefundIrr={row.pending_refund_irr}
                      financeReviewReason={row.finance_review_reason}
                      financeReviewRequired={row.finance_review_required} />
                  ),
                }] : []),
                {
                  key: "open", header: "", width: "8rem", className: "text-end",
                  cell: (row) => (
                    <span className="inline-flex flex-wrap justify-end gap-1">
                      {canFinance && onOpenFinance ? (
                        <Button variant="ghost" size="sm" onClick={() => onOpenFinance(row)} data-testid="list-open-finance">
                          مالی
                        </Button>
                      ) : null}
                      {canOpen ? (
                        <Button variant="subtle" size="sm" onClick={() => onOpen(row)} data-testid="appointment-open">
                          جزئیات
                        </Button>
                      ) : null}
                    </span>
                  ),
                },
              ]}
            />
            {data.total > 0 ? (
              <Pagination total={data.total} limit={limit} offset={safeOffset} onOffsetChange={setOffset} />
            ) : null}
          </>
        ) : null}
      </QueryBoundary>
    </section>
  );
}
