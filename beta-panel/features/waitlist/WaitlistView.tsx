"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, useMemo, useRef, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { EmptyState } from "@/components/feedback/EmptyState";
import { useSession } from "@/components/session/SessionProvider";
import { SearchableCombobox } from "@/components/forms/SearchableCombobox";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { JalaliDateField } from "@/components/forms/jalali/JalaliDateField";
import { TimeRangeField } from "@/components/forms/TimeRangeField";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Icon } from "@/components/ui/Icon";
import { PageHeader } from "@/components/ui/PageHeader";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { Pagination } from "@/components/ui/Pagination";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { apiJson, buildQuery } from "@/lib/api";
import { formatJalaliDateTime, formatTehranTime } from "@/lib/format/jalali";
import { formatCount } from "@/lib/format/numbers";
import { waitlistStatusLabel, waitlistStatusTone } from "@/lib/format/status";
import { clampOffset } from "@/lib/pagination";
import { P } from "@/lib/permissions";
import { normalizeInputDigits } from "@/lib/format/digits";
import { tehranYmdOf } from "@/lib/tehran";
import { useApiQuery } from "@/lib/use-api-query";
import { useDebouncedValue } from "@/lib/use-debounced";
import { contactStateLabel, isActiveWaitlistStatus, preferredWindow, WaitlistCreateIntent, waitlistStatusFromUrl, type WaitlistCounts, type WaitlistStatus } from "./waitlist-model";

const DEFAULT_PAGE_SIZE = 50;

type WaitlistItem = {
  id: string;
  patient_id: string;
  patient_name: string;
  service_id: string;
  service_name: string;
  priority: number;
  status: string;
  contact_state: string;
  notes: string | null;
  preferred_start_utc: string | null;
  preferred_end_utc: string | null;
  aggregate_version: number;
  can_manage: boolean;
  created_at_utc: string;
};

type WaitlistResponse = {
  items: WaitlistItem[];
  total?: number;
  status_counts?: WaitlistCounts;
  limit: number;
  offset: number;
  truncated?: boolean;
};
type ServiceRow = { id: string; service_name: string; is_active?: boolean };
type ServicesResponse = { items?: ServiceRow[] } | ServiceRow[];
type PatientHit = {
  patient_profile_id: string;
  first_name: string;
  last_name: string;
};
type PatientsResponse = { items: PatientHit[] };

const STATUS_FILTERS = [
  { value: "OPEN", label: "باز" },
  { value: "CONTACTED", label: "تماس گرفته‌شده" },
  { value: "EXPIRED", label: "منقضی" },
  { value: "CANCELLED", label: "لغوشده" },
  { value: "CONVERTED", label: "تبدیل‌شده به نوبت" },
  { value: "", label: "همه وضعیت‌ها" },
] as const;

/**
 * Future waitlist workspace — create / contact / cancel within ACR waitlist contract.
 * Booking conversion has no dedicated API; desk deep-link is the authorized path.
 */
export function WaitlistView() {
  const { can, status } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const initialStatus = waitlistStatusFromUrl(params.get("status"));
  const [refresh, setRefresh] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>(initialStatus);
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const mutationLock = useRef(false);
  const createIntent = useRef(new WaitlistCreateIntent());
  const [confirmation, setConfirmation] = useState<{ item: WaitlistItem; status: 'CANCELLED' | 'EXPIRED' } | null>(null);
  const [seenUrlStatus, setSeenUrlStatus] = useState(initialStatus);
  if (seenUrlStatus !== initialStatus) {
    setSeenUrlStatus(initialStatus);
    setStatusFilter(initialStatus);
    setOffset(0);
  }
  const initialQ = (params.get("q") ?? "").slice(0, 200);
  const [search, setSearch] = useState(initialQ);
  const debouncedSearch = useDebouncedValue(search.trim(), 200);
  const [seenUrlQ, setSeenUrlQ] = useState(initialQ);
  if (seenUrlQ !== initialQ) {
    setSeenUrlQ(initialQ);
    setSearch(initialQ);
    setOffset(0);
  }

  const [showCreate, setShowCreate] = useState(false);
  const [patientQuery, setPatientQuery] = useState("");
  const debouncedPatientQ = useDebouncedValue(patientQuery.trim(), 250);
  const [selectedPatient, setSelectedPatient] = useState<PatientHit | null>(null);
  const [serviceId, setServiceId] = useState("");
  const [priority, setPriority] = useState(100);
  const [notes, setNotes] = useState("");
  const [preferredDate, setPreferredDate] = useState("");
  const [preferredStart, setPreferredStart] = useState("");
  const [preferredEnd, setPreferredEnd] = useState("");
  const [creating, setCreating] = useState(false);

  const allowed = can(P.waitlistView) || can(P.waitlistManage);
  const canCreate = can(P.waitlistManage) && can(P.patientsSearch) && can(P.catalogServicesRead);
  const searchPending = search.trim() !== debouncedSearch;
  const listPath =
    status === "ready" && allowed
      ? `/api/v1/waitlist/entries${buildQuery({
          limit: pageSize,
          offset,
          status: statusFilter || undefined,
          q: debouncedSearch || undefined,
        })}`
      : null;
  const query = useApiQuery<WaitlistResponse>(listPath, "بارگذاری لیست انتظار ناموفق بود", refresh);

  const servicesQuery = useApiQuery<ServicesResponse>(
    status === "ready" && canCreate && showCreate ? "/api/v1/catalog/services" : null,
    "بارگذاری خدمات ناموفق بود",
  );
  const patientsQuery = useApiQuery<PatientsResponse>(
    status === "ready" && canCreate && showCreate && debouncedPatientQ.length >= 2
      ? `/api/v1/patients${buildQuery({ q: debouncedPatientQ, limit: 15 })}`
      : null,
    "جستجوی بیمار ناموفق بود",
  );

  const serviceOptions = useMemo(() => {
    const raw = servicesQuery.data;
    const items = Array.isArray(raw) ? raw : (raw?.items ?? []);
    return items
      .filter((s) => s.is_active !== false)
      .map((s) => ({ value: s.id, label: s.service_name }));
  }, [servicesQuery.data]);

  const patientOptions = useMemo(() => {
    return (patientsQuery.data?.items ?? []).map((p) => ({
      value: p.patient_profile_id,
      label: `${p.first_name} ${p.last_name}`,
    }));
  }, [patientsQuery.data]);

  const filteredItems = query.data?.items ?? [];
  const patientSearchPending = patientQuery.trim() !== debouncedPatientQ;
  const listBusy = query.loading || query.refreshing || searchPending;
  const counts = searchPending ? undefined : query.data?.status_counts;
  if (query.data && !listBusy && !query.error) {
    const nextOffset = clampOffset(query.data.total ?? filteredItems.length, pageSize, offset);
    if (nextOffset !== offset) setOffset(nextOffset);
  }

  if (status === "loading") return <PageSkeleton />;
  if (!allowed) {
    return (
      <main data-testid="waitlist-page">
        <PageHeader title="لیست انتظار" description="مشاهدهٔ این بخش نیازمند مجوز است." />
        <EmptyState title="دسترسی ندارید" description="مجوز مشاهدهٔ لیست انتظار لازم است." />
      </main>
    );
  }

  async function patchEntry(item: WaitlistItem, nextStatus: string, contactState?: string) {
    if (!can(P.waitlistManage) || !item.can_manage || mutationLock.current || listBusy || query.error || !isActiveWaitlistStatus(item.status)) return;
    mutationLock.current = true;
    setBusyId(item.id);
    setActionError(null);
    setActionMsg(null);
    const result = await apiJson(`/api/v1/waitlist/entries/${item.id}`, {
      method: "PATCH",
      body: {
        status: nextStatus,
        contact_state: contactState,
        expected_version: item.aggregate_version,
      },
      fallbackMessage: "به‌روزرسانی لیست انتظار ناموفق بود",
    });
    mutationLock.current = false;
    setBusyId(null);
    if (!result.ok) {
      setActionError(result.message);
      query.reload();
      return;
    }
    setActionMsg(`وضعیت «${waitlistStatusLabel(nextStatus)}» ثبت شد`);
    setRefresh((v) => v + 1);
  }

  async function createEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canCreate || mutationLock.current) return;
    // The shared optional date control emits an empty value for invalid typed drafts.
    // Distinguish invalid text from an intentionally omitted preferred window.
    const invalidDate = event.currentTarget.querySelector<HTMLInputElement>('[data-testid="waitlist-preferred-date"][aria-invalid="true"]');
    if (invalidDate) {
      setActionError("تاریخ ترجیحی معتبر نیست؛ آن را اصلاح یا پاک کنید.");
      invalidDate.focus();
      return;
    }
    if (!selectedPatient || !serviceId || patientSearchPending || patientsQuery.error || servicesQuery.error) {
      setActionError("بیمار و خدمت معتبر را انتخاب کنید.");
      return;
    }
    if (!Number.isInteger(priority) || priority < 1 || priority > 1000) {
      setActionError("اولویت باید عدد صحیح بین 1 و 1000 باشد.");
      return;
    }
    const window = preferredWindow(preferredDate, preferredStart, preferredEnd);
    if (!window.ok) {
      setActionError(window.message);
      return;
    }
    mutationLock.current = true;
    setCreating(true);
    setActionError(null);
    setActionMsg(null);
    const payload = {
      patient_id: selectedPatient.patient_profile_id,
      service_id: serviceId,
      priority,
      notes: notes.trim() || null,
      preferred_start_utc: window.start,
      preferred_end_utc: window.end,
    };
    let key: string;
    try {
      key = createIntent.current.keyFor(payload);
    } catch {
      mutationLock.current = false;
      setCreating(false);
      setActionError("شناسه یکتای درخواست ساخته نشد؛ صفحه را در محیط امن باز کنید.");
      return;
    }
    const result = await apiJson("/api/v1/waitlist/entries", {
      method: "POST",
      body: payload,
      idempotencyKey: key,
      fallbackMessage: "ثبت در لیست انتظار ناموفق بود",
    });
    mutationLock.current = false;
    setCreating(false);
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    createIntent.current.complete(payload);
    setActionMsg("ورودی لیست انتظار ثبت شد");
    setShowCreate(false);
    setSelectedPatient(null);
    setPatientQuery("");
    setServiceId("");
    setNotes("");
    setPreferredStart("");
    setPreferredEnd("");
    setPreferredDate("");
    setPriority(100);
    setOffset(0);
    setStatusFilter("OPEN");
    setSearch("");
    router.replace("/waitlist?status=OPEN", { scroll: false });
    setRefresh((v) => v + 1);
  }

  function selectStatus(next: string) {
    setStatusFilter(next);
    setOffset(0);
    const qs = new URLSearchParams(params.toString());
    qs.set("status", next || "ALL");
    if (search.trim()) qs.set("q", search.trim());
    else qs.delete("q");
    router.replace(`/waitlist?${qs.toString()}`, { scroll: false });
  }

  return (
    <main className="space-y-6" data-testid="waitlist-page">
      <PageHeader
        title="لیست انتظار"
        description="پیگیری درخواست‌های نوبت آینده؛ ثبت درخواست به معنی رزرو یا حضور بیمار نیست."
        actions={
          <div className="flex flex-wrap gap-2">
            {canCreate ? (
              <Button
                variant={showCreate ? "subtle" : "primary"}
                icon={showCreate ? "close" : "plus"}
                disabled={creating}
                onClick={() => setShowCreate((v) => !v)}
                data-testid="waitlist-toggle-create"
              >
                {showCreate ? "بستن فرم" : "افزودن به لیست"}
              </Button>
            ) : null}
            <Button variant="ghost" icon="refresh" disabled={listBusy || creating || !!busyId} onClick={() => setRefresh((v) => v + 1)} data-testid="waitlist-refresh">
              به‌روزرسانی
            </Button>
          </div>
        }
      />
      {query.error ? <Alert testId="waitlist-error">{query.error.message}</Alert> : null}
      {actionError ? <Alert testId="waitlist-action-error">{actionError}</Alert> : null}
      {actionMsg ? (
        <Alert tone="ok" testId="waitlist-action-msg">
          {actionMsg}
        </Alert>
      ) : null}

      {can(P.waitlistManage) && !canCreate ? <Alert tone="info">برای ثبت درخواست، دسترسی جستجوی بیمار و مشاهده خدمات نیز لازم است.</Alert> : null}

      {showCreate && canCreate ? (
        <form className="ds-card space-y-4 p-5" onSubmit={(e) => void createEntry(e)} data-testid="waitlist-create-form">
          <div>
            <h2 className="ds-section-title">درخواست جدید</h2>
            <p className="ds-hint mt-1">این درخواست ظرفیت نوبت را رزرو نمی‌کند.</p>
          </div>
          {servicesQuery.error ? <Alert testId="waitlist-services-error" action={<Button size="sm" variant="ghost" onClick={servicesQuery.reload}>تلاش دوباره</Button>}>{servicesQuery.error.message}</Alert> : null}
          {patientsQuery.error ? <Alert testId="waitlist-patients-error" action={<Button size="sm" variant="ghost" onClick={patientsQuery.reload}>تلاش دوباره</Button>}>{patientsQuery.error.message}</Alert> : null}
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <label className="text-sm font-medium text-[var(--ds-heading)]" htmlFor="waitlist-patient-q">
                جستجوی بیمار
              </label>
              <input
                id="waitlist-patient-q"
                className="ds-input"
                value={patientQuery}
                onChange={(e) => {
                  setPatientQuery(normalizeInputDigits(e.target.value));
                  setSelectedPatient(null);
                }}
                placeholder="نام یا بخشی از نام"
                disabled={creating}
                data-testid="waitlist-patient-search"
              />
              <SearchableCombobox
                label="انتخاب بیمار"
                options={patientSearchPending || patientsQuery.loading || patientsQuery.refreshing || patientsQuery.error ? [] : patientOptions}
                disabled={creating || patientSearchPending || patientsQuery.loading || patientsQuery.refreshing || !!patientsQuery.error}
                value={selectedPatient?.patient_profile_id ?? ""}
                onChange={(id) => {
                  const hit = (patientsQuery.data?.items ?? []).find((p) => p.patient_profile_id === id);
                  setSelectedPatient(hit ?? null);
                }}
                testId="waitlist-patient-select"
                hint={selectedPatient ? `${selectedPatient.first_name} ${selectedPatient.last_name}` : "حداقل 2 حرف جستجو کنید"}
              />
            </div>
            <SearchableCombobox
              label="خدمت"
              options={serviceOptions}
              disabled={creating || servicesQuery.loading || servicesQuery.refreshing || !!servicesQuery.error}
              value={serviceId}
              onChange={setServiceId}
              testId="waitlist-service-select"
            />
            <label className="text-sm">
              اولویت درخواست
              <input
                type="number"
                className="ds-input mt-1"
                min={1}
                max={1000}
                step={1}
                value={priority}
                disabled={creating}
                onChange={(e) => setPriority(Number(e.target.value))}
                data-testid="waitlist-priority"
              />
              <span className="ds-hint block mt-1">1 تا 1000؛ عدد کمتر در صف مقدم است.</span>
            </label>
            <div className="md:col-span-2 grid gap-3 md:grid-cols-2">
              <JalaliDateField label="تاریخ ترجیحی" value={preferredDate} onChange={setPreferredDate} testId="waitlist-preferred-date" allowClear disabled={creating} />
              <TimeRangeField label="بازه ساعت ترجیحی" value={{ from: preferredStart, to: preferredEnd }} onChange={(range) => { setPreferredStart(range.from); setPreferredEnd(range.to); }} openEnded enforceOrder testId="waitlist-preferred-time" disabled={creating} />
              <p className="ds-hint md:col-span-2">اختیاری است؛ تاریخ و هر دو ساعت را با هم وارد کنید.</p>
            </div>
            <label className="text-sm md:col-span-2">
              یادداشت (اختیاری)
              <textarea
                className="ds-input mt-1 min-h-20 resize-y"
                rows={3}
                disabled={creating}
                value={notes}
                maxLength={500}
                onChange={(e) => setNotes(e.target.value)}
                data-testid="waitlist-notes"
              />
              <span className="ds-hint block text-end tabular-nums">{notes.length}/500</span>
            </label>
          </div>
          <Button
            type="submit"
            loading={creating}
            disabled={creating || !!busyId || !selectedPatient || !serviceId || patientSearchPending || !!patientsQuery.error || !!servicesQuery.error}
            title={!selectedPatient || !serviceId ? "بیمار و خدمت الزامی است" : undefined}
            data-testid="waitlist-create-submit"
          >
            ثبت در لیست انتظار
          </Button>
        </form>
      ) : null}

      <section aria-label="خلاصه لیست انتظار" className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6" data-testid="waitlist-summary" aria-busy={listBusy}>
        {STATUS_FILTERS.map(({ value, label }) => {
          const count = counts ? (value ? counts[value as WaitlistStatus] : Object.values(counts).reduce((sum, n) => sum + n, 0)) : null;
          return (
            <button type="button" key={value || "ALL"}
              aria-pressed={statusFilter === value}
              onClick={() => selectStatus(value)}
              data-testid={`waitlist-summary-${value || "ALL"}`}
              className={`ds-card min-w-0 p-3 text-start transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 ${statusFilter === value ? "ring-2 ring-[var(--ds-accent)]" : "hover:border-[var(--ds-accent)]"}`}>
              <span className="block text-xs text-[var(--ds-text-muted)]">{label}</span>
              <span className="mt-1 block text-xl font-bold tabular-nums text-[var(--ds-heading)]">{count === null || query.error ? "—" : formatCount(count)}</span>
            </button>
          );
        })}
      </section>
      <div className="ds-card grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-[minmax(9rem,1fr)_minmax(12rem,2fr)_minmax(7rem,0.65fr)_auto] items-end" data-testid="waitlist-filters">
        <SelectMenu
          label="وضعیت"
          value={statusFilter}
          options={STATUS_FILTERS.map(({value, label}) => ({value, label}))}
          onChange={selectStatus}
          testId="waitlist-status-filter"
        />
        <label className="text-sm">
          جستجو در کل لیست
          <input
            className="ds-input mt-1"
            value={search}
            maxLength={200}
            onChange={(e) => {
              const next = normalizeInputDigits(e.target.value);
              setSearch(next);
              setOffset(0);
              const qs = new URLSearchParams(params.toString());
              qs.set("status", statusFilter || "ALL");
              if (next.trim()) qs.set("q", next.trim());
              else qs.delete("q");
              const encoded = qs.toString();
              router.replace(encoded ? `/waitlist?${encoded}` : "/waitlist", { scroll: false });
            }}
            placeholder="نام بیمار، خدمت یا یادداشت"
            data-testid="waitlist-search"
          />
        </label>
        <SelectMenu label="تعداد در صفحه" value={String(pageSize)} options={[10, 25, 50, 100].map(n => ({ value: String(n), label: String(n) }))} onChange={value => { setPageSize(Number(value)); setOffset(0); }} testId="waitlist-page-size" />
        <Button variant="cancel" icon="close" disabled={!search && statusFilter === "OPEN"} onClick={() => { setSearch(""); setOffset(0); setStatusFilter("OPEN"); router.replace("/waitlist?status=OPEN", {scroll: false}); }} data-testid="waitlist-clear-filters">پاک کردن</Button>
        {debouncedSearch ? (
          <p className="ds-hint col-span-full" data-testid="waitlist-search-scope-hint">
            جستجو در تمام درخواست‌های مجاز، با فیلتر وضعیت فعلی اعمال می‌شود.
          </p>
        ) : null}
      </div>

      {listBusy ? <p role="status" className="ds-hint">در حال دریافت درخواست‌ها…</p> : null}
      {query.error ? <Button variant="ghost" onClick={query.reload}>تلاش دوباره</Button> : null}
      {query.data && !query.error ? <p className="ds-hint tabular-nums" data-testid="waitlist-total">مجموع نتایج: {formatCount(query.data.total ?? filteredItems.length)}</p> : null}
      {!listBusy && !query.error && query.data && filteredItems.length === 0 ? (
        <EmptyState
          title="موردی نیست"
          description={
            statusFilter === "OPEN"
              ? "در حال حاضر ورودی بازی در لیست انتظار وجود ندارد."
              : "با فیلتر فعلی موردی یافت نشد."
          }
        />
      ) : (
        <ul className="space-y-3" data-testid="waitlist-items">
          {(!query.error && !searchPending ? filteredItems : []).map((item) => (
            <li
              key={item.id}
              className="ds-card grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center"
              data-testid="waitlist-item"
            >
              <div className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-semibold break-words text-[var(--ds-heading)]">{item.patient_name}</p>
                  <StatusBadge tone={waitlistStatusTone(item.status)}>{waitlistStatusLabel(item.status)}</StatusBadge>
                </div>
                <p className="text-sm break-words text-[var(--ds-text-muted)]">
                  {item.service_name} · اولویت {formatCount(item.priority)}
                </p>
                <p className="text-xs text-[var(--ds-text-muted)]" data-testid="waitlist-contact-state">{contactStateLabel(item.contact_state)}</p>
                {item.preferred_start_utc && item.preferred_end_utc ? (
                  <p className="mt-1 text-xs text-[var(--ds-text-muted)]" data-testid="waitlist-preferred-window">
                    بازه ترجیحی: {formatJalaliDateTime(item.preferred_start_utc)} –{" "}
                    {tehranYmdOf(item.preferred_start_utc) === tehranYmdOf(item.preferred_end_utc) ? formatTehranTime(item.preferred_end_utc) : formatJalaliDateTime(item.preferred_end_utc)}
                  </p>
                ) : <p className="text-xs text-[var(--ds-text-muted)]">بدون بازه ترجیحی</p>}
                {item.notes ? <p className="mt-1 whitespace-pre-wrap break-words text-sm text-[var(--ds-text-muted)]">{item.notes}</p> : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {can(P.waitlistManage) && item.can_manage && isActiveWaitlistStatus(item.status) ? (
                  <>
                    {item.status === "OPEN" ? (
                      <Button
                        size="sm"
                        loading={busyId === item.id}
                        disabled={!!busyId || creating || listBusy}
                        onClick={() => void patchEntry(item, "CONTACTED", "CONTACTED")}
                        data-testid="waitlist-contact"
                      >
                        تماس گرفته شد
                      </Button>
                    ) : null}
                    {item.status === "OPEN" || item.status === "CONTACTED" ? (
                      <Button
                        size="sm"
                        variant="subtle"
                        loading={busyId === item.id}
                        disabled={!!busyId || creating || listBusy}
                        onClick={() => setConfirmation({item, status: "EXPIRED"})}
                        data-testid="waitlist-expire"
                      >
                        منقضی
                      </Button>
                    ) : null}
                    {item.status === "CONTACTED" ? (
                      <Button
                        size="sm"
                        variant="subtle"
                        loading={busyId === item.id}
                        disabled={!!busyId || creating || listBusy}
                        onClick={() => void patchEntry(item, "OPEN", "NONE")}
                        data-testid="waitlist-reopen"
                      >
                        بازگشایی
                      </Button>
                    ) : null}
                    {["OPEN", "CONTACTED"].includes(item.status) ? (
                      <Button
                        size="sm"
                        variant="danger"
                        loading={busyId === item.id}
                        disabled={!!busyId || creating || listBusy}
                        onClick={() => setConfirmation({item, status: "CANCELLED"})}
                        data-testid="waitlist-cancel"
                      >
                        لغو درخواست
                      </Button>
                    ) : null}
                    {can(P.appointmentsSchedule) && can(P.patientsSearch) && !listBusy && ["OPEN","CONTACTED"].includes(item.status) ? (
                      <Link
                        href={`/desk?patient=${item.patient_id}&service=${item.service_id}${can(P.waitlistConvert) && item.can_manage && ["OPEN","CONTACTED"].includes(item.status) ? "&waitlist=" + item.id : ""}`}
                        className="ds-btn ds-btn-sm ds-btn-primary"
                        title="انتخاب زمان و ثبت نوبت در پذیرش"
                        data-testid="waitlist-book-desk"
                      >
                        <Icon name="calendar" size="sm" /> نوبت در میز پذیرش
                      </Link>
                    ) : null}
                  </>
                ) : null}
                {can(P.patientsViewProfile) ? <Link
                  href={`/patients/${item.patient_id}`}
                  className="ds-btn ds-btn-sm ds-btn-navigation"
                  data-testid="waitlist-patient-link"
                >
                  پرونده
                </Link> : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      {query.data && !query.error && (query.data.total ?? 0) > 0 ? (
        <Pagination
          total={query.data.total ?? query.data.items.length}
          limit={pageSize}
          offset={offset}
          onOffsetChange={setOffset}
        />
      ) : null}
      <ConfirmDialog
        open={confirmation !== null}
        title={confirmation?.status === "EXPIRED" ? "منقضی کردن درخواست" : "لغو درخواست"}
        confirmLabel={confirmation?.status === "EXPIRED" ? "تأیید انقضا" : "تأیید لغو"}
        tone="danger"
        onCancel={() => setConfirmation(null)}
        onConfirm={() => {
          const selected = confirmation;
          setConfirmation(null);
          if (selected) void patchEntry(selected.item, selected.status);
        }}
        testId="waitlist-confirm-terminal"
      >
        <p>درخواست {confirmation?.item.patient_name} برای {confirmation?.item.service_name} بسته خواهد شد و قابل بازگشایی نیست.</p>
        <p className="ds-hint">این تغییر نوبت رزروشده یا پرداخت بیمار را تغییر نمی‌دهد.</p>
      </ConfirmDialog>
    </main>
  );
}
