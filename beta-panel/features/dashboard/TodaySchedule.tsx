"use client";
import {CourseLabel} from "@/features/courses/CourseLabel";

import Link from "next/link";
import { EmptyState } from "@/components/feedback/EmptyState";
import { Alert } from "@/components/feedback/Alert";
import { AppointmentNoteMarker } from "@/features/appointments/AppointmentNoteMarker";
import { BookingChannelIndicator } from "@/components/dashboard/BookingChannelIndicator";
import { FinanceStatusPopover } from "@/components/dashboard/FinanceStatusPopover";
import { OpsStatusMenu } from "@/components/dashboard/OpsStatusMenu";
import { Pagination } from "@/components/ui/Pagination";
import { DataTable } from "@/components/tables/DataTable";
import { InformationalTooltip } from "@/components/ui/IconTooltip";
import { Icon } from "@/components/ui/Icon";
import { useEffect, useRef, useState } from "react";
import { useToast } from "@/components/feedback/Toast";
import { apiJson } from "@/lib/api";
import { formatTehran } from "@/lib/client";
import { formatTehranTime } from "@/lib/format/jalali";
import { P } from "@/lib/permissions";
import { useNow } from "@/lib/use-now";
import { needsOperationalStatus } from "@/lib/format/operational-status";
import type { CalendarItem } from "@/features/appointments/types";
import type { FinanceDrawerTarget } from "@/features/finance/AppointmentFinanceDrawer";
import { DashboardFilterPanel } from "./DashboardFilterPanel";
import { countAdvFilters, type DashboardAdvFilters } from "./filter-types";
import { DAY_PAGE_SIZES } from "./types";

type DayQuery = {
  data: { items: CalendarItem[]; total?: number } | null;
  error: { message: string } | null;
  loading: boolean;
  refreshing: boolean;
  stale: boolean;
  reload: () => void;
};

type Props = {
  today: string;
  query: DayQuery;
  can: (code: string) => boolean;
  filterKey?: string;
  filterLabel: string;
  search: string;
  onSearchChange: (value: string) => void;
  pageSize: (typeof DAY_PAGE_SIZES)[number];
  onPageSizeChange: (value: (typeof DAY_PAGE_SIZES)[number]) => void;
  offset: number;
  onOffsetChange: (value: number) => void;
  filtersPending: boolean;
  onOpenFinance?: (target: FinanceDrawerTarget) => void;
  onOpenAppointment?: (appointmentId: string, mode?: "view" | "reschedule" | "cancel" | "outcome" | "notes") => void;
  filtersOpen: boolean;
  onToggleFilters: () => void;
  hasActiveFilters: boolean;
  onClearAll: () => void;
  adv: DashboardAdvFilters;
  onAdvChange: (next: DashboardAdvFilters) => void;
  onlineReview: "all" | "unreviewed" | "reviewed";
  onOnlineReviewChange: (v: "all" | "unreviewed" | "reviewed") => void;
  services: { value: string; label: string }[];
  onMutated?: () => void;
};

/** Server-paginated schedule — metric cards drive the server metric filter. */
export function TodaySchedule({
  today,
  query,
  can,
  filterKey = "today",
  filterLabel,
  search,
  onSearchChange,
  pageSize,
  onPageSizeChange,
  offset,
  onOffsetChange,
  filtersPending,
  onOpenFinance,
  onOpenAppointment,
  filtersOpen,
  onToggleFilters,
  hasActiveFilters,
  onClearAll,
  adv,
  onAdvChange,
  onlineReview,
  onOnlineReviewChange,
  services,
  onMutated,
}: Props) {
  const now = useNow();
  const toast = useToast();
  const reviewing = useRef(false);
  const [reviewBusyId, setReviewBusyId] = useState<string | null>(null);
  const items = query.data?.items ?? [];
  const isOnline = filterKey === "online";
  const transitioning = filtersPending || query.stale;
  const total = query.data?.total ?? 0;
  const pending = query.refreshing || transitioning || query.loading;
  const initialLoad = pending && !query.data && !query.error;
  const [showPending, setShowPending] = useState(false);
  useEffect(() => {
    const timeout = window.setTimeout(() => setShowPending(pending), pending ? 160 : 0);
    return () => window.clearTimeout(timeout);
  }, [pending]);
  const advCount = countAdvFilters(adv);

  async function markReviewed(appointmentId: string) {
    if (reviewing.current || !can(P.appointmentsList)) return;
    reviewing.current = true;
    setReviewBusyId(appointmentId);
    const result = await apiJson(`/api/v1/dashboard/online-bookings/${appointmentId}/review`, {
      method: "POST",
      body: {},
      fallbackMessage: "ثبت بررسی رزرو آنلاین ناموفق بود",
    });
    reviewing.current = false;
    setReviewBusyId(null);
    if (!result.ok) {
      toast.failure(result.message);
      return;
    }
    toast.success("بررسی رزرو آنلاین ثبت شد");
    onMutated?.();
  }

  return (
    <section className="ds-schedule-section" aria-label="برنامهٔ امروز" data-testid="today-schedule">
      <div className="ds-schedule-filter-group">
      <div className="ds-schedule-toolbar" data-testid="dashboard-day-toolbar">
        <h2 className="ds-section-title ds-schedule-title" data-testid="schedule-title">
          {filterLabel}
        </h2>
        <div className="ds-schedule-toolbar-actions">
          <div className="ds-schedule-search">
          <input
            className="ds-input ds-day-search"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="نام، تماس یا کد ملی"
            data-testid="dashboard-day-search"
            data-toast-focus
            aria-label="نام بیمار، شماره تماس یا کد ملی"
          />
          {pending && showPending && search.trim() ? <span className="ds-spinner" aria-hidden="true" data-testid="schedule-search-spinner" /> : null}
          </div>
          <button
            type="button"
            className="ds-btn ds-filter-trigger"
            aria-expanded={filtersOpen}
            aria-label="فیلتر پیشرفته"
            data-testid="filter-toggle"
            data-active={advCount > 0 || filterKey !== "today" || undefined}
            onClick={onToggleFilters}
          >
            <Icon name="filter" />
            {advCount > 0 || filterKey !== "today" ? (
              <span className="ds-filter-dot" aria-hidden="true" />
            ) : null}
          </button>
          {hasActiveFilters ? (
            <button
              type="button"
              className="ds-btn ds-btn-danger-soft ds-dashboard-clear whitespace-nowrap"
              data-testid="clear-all-filters"
              onClick={onClearAll}
            >
              پاک کردن فیلترها
            </button>
          ) : null}
          <Link
            href={`/appointments?date=${today}&view=list`}
            className="ds-btn ds-btn-subtle ds-dashboard-manage inline-flex items-center gap-1 whitespace-nowrap"
            data-testid="goto-appointments-mgmt"
          >
            مدیریت نوبت‌ها
            <Icon name="chevronLeft" size="sm" />
          </Link>
        </div>
      </div>

      <DashboardFilterPanel
        open={filtersOpen}
        adv={adv}
        onChange={onAdvChange}
        services={services}
        isOnline={isOnline}
        onlineReview={onlineReview}
        onOnlineReviewChange={onOnlineReviewChange}
      />
      </div>

      <span className="sr-only" role="status">{pending ? "در حال دریافت نوبت‌ها…" : ""}</span>
      <DataTable
          rows={items}
          rowKey={(row) => row.appointment_id}
          rowTestId="dashboard-row"
          keepEmptyTable
          stale={transitioning}
          refreshing={pending}
          scheduleLoading={{ skeletonRows: initialLoad ? Math.min(pageSize, 5) : 0, showProgress: pending && showPending && !initialLoad }}
          minWidth="60rem"
          className="ds-schedule-table"
          empty={
            query.error ? <div className="space-y-2 p-4">
              <Alert>{query.error.message}</Alert>
              <button type="button" className="ds-btn ds-btn-subtle ds-btn-sm" onClick={query.reload}>تلاش دوباره</button>
            </div> :
            <EmptyState
              icon="calendar"
              title={hasActiveFilters ? "هیچ نوبتی مطابق فیلترها پیدا نشد." : "برای امروز نوبتی ثبت نشده است."}
              description={hasActiveFilters ? "فیلتر یا جست‌وجو را تغییر دهید." : undefined}
              action={!hasActiveFilters && can(P.appointmentsSchedule) ? (
                <Link href="/desk" className="ds-btn ds-btn-primary">نوبت‌دهی جدید</Link>
              ) : undefined}
            />
          }
          columns={[
            {
              key: "patient",
              header: "نام بیمار",
              className: "ds-cell-center",
              width: "15%",
              cell: (row) => (
                <span className="ds-cell-stack">
                  <span className="inline-flex items-center justify-center gap-1.5">
                    <Link href={`/patients/${row.patient_profile_id}`} className="hover:underline">
                      {row.patient_first_name} {row.patient_last_name}
                    </Link>
                    <BookingChannelIndicator channel={row.booking_channel} />
                  </span>
                  {(row.display_phone ?? row.patient_phone_masked) ? (
                    <span className="ltr-isolate text-xs text-[var(--ds-text-muted)]" dir="ltr">
                      {(row.display_phone ?? row.patient_phone_masked)}
                    </span>
                  ) : null}
                </span>
              ),
            },
            {
              key: "identity",
              header: "کد ملی و بیمه",
              className: "ds-cell-center",
              width: "14%",
              cell: (row) => (
                <span className="ds-cell-stack text-sm">
                  <span className="ltr-isolate tabular-nums" dir="ltr">
                    {(row.display_identifier ?? row.national_id_masked) || "—"}
                  </span>
                  <span className="text-xs text-[var(--ds-text-muted)]">{row.insurance_label || "بیمه نامشخص"}</span>
                </span>
              ),
            },
            {
              key: "time",
              header: "ساعت",
              width: "8%",
              className: "ds-cell-center tabular-nums whitespace-nowrap",
              cell: (row) => (
                <span className="ds-cell-stack">
                  <InformationalTooltip className="ds-timestamp-info" tone="info"
                    description={`زمان نوبت: ${formatTehran(row.scheduled_start_at_utc)}`}
                    tooltipTestId="appointment-time-tooltip">
                    {formatTehranTime(row.scheduled_start_at_utc)}
                  </InformationalTooltip>
                  {isOnline && row.created_at_utc ? (
                    <InformationalTooltip className="ds-timestamp-info ds-booking-time" tone="info"
                      description={`زمان ثبت رزرو: ${formatTehran(row.created_at_utc)}`}
                      tooltipTestId="booking-time-tooltip">
                      رزرو: {formatTehranTime(row.created_at_utc)}
                    </InformationalTooltip>
                  ) : null}
                </span>
              ),
            },
            {
              key: "service",
              header: "خدمت درمانی",
              className: "ds-cell-center",
              width: "17%",
              cell: (row) => (
                <span className="ds-cell-stack">
                  <span>{row.service_name}<CourseLabel item={row}/></span>
                  <span className="text-xs text-[var(--ds-text-muted)]">
                    {row.practitioner_name || "بدون ارائه‌دهنده تخصیص‌یافته"}
                  </span>
                </span>
              ),
            },
            {
              key: "finance",
              header: "وضعیت مالی",
              className: "ds-cell-center ds-schedule-status-cell",
              width: "24%",
              cell: (row) => (
                <FinanceStatusPopover
                  appointmentId={row.appointment_id}
                  patientId={row.patient_profile_id}
                  code={row.financial_status_code}
                  draftEligible={row.finance_draft_eligible}
                  label={row.financial_status_label}
                  outstandingIrr={row.outstanding_irr}
                  pendingRefundIrr={row.pending_refund_irr}
                  financeReviewReason={row.finance_review_reason}
                  paymentMethodLabel={row.payment_method_label}
                  financeReviewRequired={
                    row.finance_review_required ||
                    (row.status === "COMPLETED" &&
                      (!row.financial_status_code || row.financial_status_code === "UNKNOWN"))
                  }
                  canEdit={can(P.financeInvoiceView) || can(P.financeReceiptRecord)}
                  canViewDetail={can(P.financeInvoiceView)}
                  onChanged={onMutated}
                  onOpenDetail={
                    onOpenFinance
                      ? (intent, invoiceId, lineId) =>
                          onOpenFinance({
                            appointmentId: row.appointment_id,
                            patientId: row.patient_profile_id,
                            patientName: `${row.patient_first_name} ${row.patient_last_name}`,
                            serviceName: row.service_name,
                            financialStatusCode: row.financial_status_code,
                            intent, invoiceId, lineId,
                          })
                      : undefined
                  }
                />
              ),
            },
            {
              key: "ops",
              header: "عملیات پذیرش",
              width: "22%",
              className: "ds-cell-center ds-schedule-status-cell",
              cell: (row) => (
                <span className="ds-cell-stack ds-schedule-ops-stack gap-1">
                  <span className="ds-schedule-ops-row">
                  <span className="ds-schedule-ops-main">
                  <OpsStatusMenu
                    appointmentId={row.appointment_id}
                    aggregateVersion={row.aggregate_version}
                    status={row.status}
                    needsStatus={needsOperationalStatus(row.status, row.scheduled_end_at_utc, now)}
                    canEdit={row.capacity_pool === "MANUAL" && (["CONFIRMED", "CHECKED_IN"].includes(row.status) && (can(P.appointmentsComplete) || can(P.appointmentsCancel)))}
                    canComplete={row.capacity_pool === "MANUAL" && ["CONFIRMED", "CHECKED_IN"].includes(row.status) && can(P.appointmentsComplete)}
                    canCancel={row.capacity_pool === "MANUAL" && ["CONFIRMED", "CHECKED_IN"].includes(row.status) && can(P.appointmentsCancel)}
                    canReschedule={row.capacity_pool === "MANUAL" && row.status === "CONFIRMED" && can(P.appointmentsDetails) && can(P.appointmentsReschedule)}
                    onChanged={onMutated}
                    onOpenDetail={can(P.appointmentsDetails) && onOpenAppointment ? (mode) => onOpenAppointment(row.appointment_id, mode ?? "view") : undefined}
                  />
                  </span>
                  {row.has_operational_notes && can(P.appointmentsDetails) && onOpenAppointment ? (
                  <span className="ds-appointment-note-slot">
                    <AppointmentNoteMarker onOpen={() => onOpenAppointment(row.appointment_id, "notes")} />
                  </span>
                  ) : null}
                  </span>
                  {isOnline && onlineReview === "reviewed" && row.online_reviewed === true ? (
                    <span className="ds-badge ds-badge-ok ds-online-review" data-testid="online-reviewed-chip">
                      بررسی‌شده
                    </span>
                  ) : null}
                  {isOnline && onlineReview === "unreviewed" && can(P.appointmentsList) && row.status === "CONFIRMED" && row.online_reviewed === false && (row.booking_channel === "ONLINE_WEB" || row.booking_channel === "ONLINE_BOT") ? (
                    <button
                      type="button"
                      className="ds-btn ds-btn-sm ds-btn-ghost ds-online-review"
                      data-testid="online-mark-reviewed"
                      disabled={!!reviewBusyId || transitioning}
                      aria-busy={reviewBusyId === row.appointment_id}
                      onClick={() => void markReviewed(row.appointment_id)}
                    >
                      <Icon name="check" size="sm" /> {reviewBusyId === row.appointment_id ? "در حال ثبت…" : "تأیید بررسی"}
                    </button>
                  ) : null}
                </span>
              ),
            },
          ]}
        />

        <Pagination
          dashboard
          total={total}
          limit={pageSize}
          offset={offset}
          pageSizes={DAY_PAGE_SIZES}
          pending={transitioning || query.loading}
          onPageSizeChange={(size) => onPageSizeChange(size as (typeof DAY_PAGE_SIZES)[number])}
          onOffsetChange={onOffsetChange}
        />
    </section>
  );
}
