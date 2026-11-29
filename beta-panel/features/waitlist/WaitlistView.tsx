"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, useMemo, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { EmptyState } from "@/components/feedback/EmptyState";
import { useSession } from "@/components/session/SessionProvider";
import { SearchableCombobox } from "@/components/forms/SearchableCombobox";
import { SelectField } from "@/components/forms/SelectField";
import { JalaliDateField } from "@/components/forms/jalali/JalaliDateField";
import { TimeRangeField } from "@/components/forms/TimeRangeField";
import { Button } from "@/components/ui/Button";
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
import { tehranLocalToUtcIso, tehranTodayYmd } from "@/lib/tehran";
import { useApiQuery } from "@/lib/use-api-query";
import { useDebouncedValue } from "@/lib/use-debounced";

const WAITLIST_PAGE_SIZE = 50;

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
};

type WaitlistResponse = {
  items: WaitlistItem[];
  total?: number;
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
const WAITLIST_STATUS_VALUES = new Set<string>(["OPEN", "CONTACTED", "EXPIRED", "CANCELLED", "CONVERTED"]);

function waitlistStatusFromUrl(raw: string | null): string {
  if (raw == null) return "OPEN";
  if (raw === "" || raw === "ALL") return "";
  return WAITLIST_STATUS_VALUES.has(raw) ? raw : "OPEN";
}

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
  const [preferredDate, setPreferredDate] = useState(() => tehranTodayYmd());
  const [preferredStart, setPreferredStart] = useState("");
  const [preferredEnd, setPreferredEnd] = useState("");
  const [creating, setCreating] = useState(false);

  const allowed = can(P.waitlistView) || can(P.waitlistManage);
  const listPath =
    status === "ready" && allowed
      ? `/api/v1/waitlist/entries${buildQuery({
          limit: WAITLIST_PAGE_SIZE,
          offset,
          status: statusFilter || undefined,
          q: debouncedSearch || undefined,
        })}`
      : null;
  const query = useApiQuery<WaitlistResponse>(listPath, "بارگذاری لیست انتظار ناموفق بود", refresh);

  const servicesQuery = useApiQuery<ServicesResponse>(
    status === "ready" && can(P.waitlistManage) && showCreate ? "/api/v1/catalog/services" : null,
    "بارگذاری خدمات ناموفق بود",
  );
  const patientsQuery = useApiQuery<PatientsResponse>(
    status === "ready" && can(P.waitlistManage) && showCreate && debouncedPatientQ.length >= 2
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
    if (!can(P.waitlistManage) || busyId || query.loading || query.refreshing || query.error || !["OPEN", "CONTACTED"].includes(item.status)) return;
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
    setBusyId(null);
    if (!result.ok) {
      setActionError(result.message);
      query.reload();
      return;
    }
    setActionMsg(`وضعیت «${waitlistStatusLabel(nextStatus)}» ثبت شد`);
    setRefresh((v) => v + 1);
  }

  async function createEntry(event: FormEvent) {
    event.preventDefault();
    if (!can(P.waitlistManage) || creating) return;
    if (!selectedPatient || !serviceId) {
      setActionError("بیمار و خدمت الزامی است");
      return;
    }
    let preferred_start_utc: string | null = null;
    let preferred_end_utc: string | null = null;
    if (preferredStart && preferredEnd) {
      if (!preferredDate || !/^\d{4}-\d{2}-\d{2}$/.test(preferredDate)) {
        setActionError("تاریخ ترجیحی معتبر را وارد کنید");
        return;
      }
      preferred_start_utc = tehranLocalToUtcIso(`${preferredDate}T${preferredStart}`);
      preferred_end_utc = tehranLocalToUtcIso(`${preferredDate}T${preferredEnd}`);
      if (new Date(preferred_end_utc).getTime() <= new Date(preferred_start_utc).getTime()) {
        setActionError("پایان بازهٔ ترجیحی باید بعد از شروع باشد");
        return;
      }
    } else if (preferredStart || preferredEnd) {
      setActionError("برای بازهٔ ترجیحی، هم شروع و هم پایان را وارد کنید");
      return;
    }
    setCreating(true);
    setActionError(null);
    setActionMsg(null);
    const result = await apiJson("/api/v1/waitlist/entries", {
      method: "POST",
      body: {
        patient_id: selectedPatient.patient_profile_id,
        service_id: serviceId,
        priority,
        notes: notes.trim() || null,
        preferred_start_utc,
        preferred_end_utc,
      },
      fallbackMessage: "ثبت در لیست انتظار ناموفق بود",
    });
    setCreating(false);
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setActionMsg("ورودی لیست انتظار ثبت شد");
    setShowCreate(false);
    setSelectedPatient(null);
    setPatientQuery("");
    setServiceId("");
    setNotes("");
    setPreferredStart("");
    setPreferredEnd("");
    setPreferredDate(tehranTodayYmd());
    setPriority(100);
    setOffset(0);
    setStatusFilter("OPEN");
    setSearch("");
    router.replace("/waitlist?status=OPEN", { scroll: false });
    setRefresh((v) => v + 1);
  }

  return (
    <main className="space-y-6" data-testid="waitlist-page">
      <PageHeader
        title="لیست انتظار آینده"
        description="درخواست‌های نوبت آینده را ثبت و پیگیری کنید. برای رزرو از میز پذیرش استفاده کنید؛ ثبت نوبت در پذیرش، این درخواست را خودکار نمی‌بندد."
        actions={
          <div className="flex flex-wrap gap-2">
            {can(P.waitlistManage) ? (
              <Button
                variant={showCreate ? "subtle" : "primary"}
                onClick={() => setShowCreate((v) => !v)}
                data-testid="waitlist-toggle-create"
              >
                {showCreate ? "بستن فرم" : "افزودن به لیست"}
              </Button>
            ) : null}
            <Button variant="ghost" icon="refresh" onClick={() => setRefresh((v) => v + 1)} data-testid="waitlist-refresh">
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

      {showCreate && can(P.waitlistManage) ? (
        <form className="ds-card space-y-4 p-5" onSubmit={(e) => void createEntry(e)} data-testid="waitlist-create-form">
          <h2 className="ds-section-title">ثبت ورودی جدید</h2>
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
                data-testid="waitlist-patient-search"
              />
              <SearchableCombobox
                label="انتخاب بیمار"
                options={patientOptions}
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
              value={serviceId}
              onChange={setServiceId}
              testId="waitlist-service-select"
            />
            <label className="text-sm">
              اولویت (1–1000، کمتر = زودتر)
              <input
                type="number"
                className="ds-input mt-1"
                min={1}
                max={1000}
                value={priority}
                onChange={(e) => setPriority(Math.min(1000, Math.max(1, Number(e.target.value) || 100)))}
                data-testid="waitlist-priority"
              />
            </label>
            <JalaliDateField label="تاریخ ترجیحی (اختیاری)" value={preferredDate} onChange={setPreferredDate} testId="waitlist-preferred-date" allowClear disabled={creating} />
            <TimeRangeField label="بازه ساعت ترجیحی (اختیاری)" value={{ from: preferredStart, to: preferredEnd }} onChange={(range) => { setPreferredStart(range.from); setPreferredEnd(range.to); }} openEnded enforceOrder testId="waitlist-preferred-time" disabled={creating} />
            <label className="text-sm md:col-span-2">
              یادداشت (اختیاری)
              <input
                className="ds-input mt-1"
                value={notes}
                maxLength={500}
                onChange={(e) => setNotes(e.target.value)}
                data-testid="waitlist-notes"
              />
            </label>
          </div>
          <Button
            type="submit"
            loading={creating}
            disabled={creating || !selectedPatient || !serviceId}
            title={!selectedPatient || !serviceId ? "بیمار و خدمت الزامی است" : undefined}
            data-testid="waitlist-create-submit"
          >
            ثبت در لیست انتظار
          </Button>
        </form>
      ) : null}

      <div className="flex flex-wrap items-end gap-3" data-testid="waitlist-filters">
        <SelectField
          label="وضعیت"
          value={statusFilter}
          data-testid="waitlist-status-filter"
          onChange={(e) => {
            const next = e.target.value;
            setStatusFilter(next);
            setOffset(0);
            const qs = new URLSearchParams(params.toString());
            if (next) qs.set("status", next);
            else qs.set("status", "ALL");
            const encoded = qs.toString();
            router.replace(encoded ? `/waitlist?${encoded}` : "/waitlist");
          }}
        >
          {STATUS_FILTERS.map((s) => (
            <option key={s.value || "all"} value={s.value}>
              {s.label}
            </option>
          ))}
        </SelectField>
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
              if (next.trim()) qs.set("q", next.trim());
              else qs.delete("q");
              const encoded = qs.toString();
              router.replace(encoded ? `/waitlist?${encoded}` : "/waitlist", { scroll: false });
            }}
            placeholder="نام بیمار، خدمت یا یادداشت"
            data-testid="waitlist-search"
          />
        </label>
        {debouncedSearch ? (
          <p className="ds-hint w-full" data-testid="waitlist-search-scope-hint">
            جستجو در تمام درخواست‌های مجاز، با فیلتر وضعیت فعلی اعمال می‌شود.
          </p>
        ) : null}
      </div>

      {query.loading || query.refreshing ? <p role="status" className="ds-hint">در حال دریافت درخواست‌ها…</p> : null}
      {query.error ? <Button variant="ghost" onClick={query.reload}>تلاش دوباره</Button> : null}
      {query.data && !query.error ? <p className="ds-hint tabular-nums" data-testid="waitlist-total">مجموع نتایج: {formatCount(query.data.total ?? filteredItems.length)}</p> : null}
      {!query.loading && !query.error && query.data && filteredItems.length === 0 ? (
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
          {(!query.error ? filteredItems : []).map((item) => (
            <li
              key={item.id}
              className="ds-card flex flex-wrap items-center justify-between gap-3 p-4"
              data-testid="waitlist-item"
            >
              <div className="min-w-0">
                <p className="font-semibold text-[var(--ds-heading)]">{item.patient_name}</p>
                <p className="text-sm text-[var(--ds-text-muted)]">
                  {item.service_name} · اولویت {formatCount(item.priority)}
                </p>
                {item.preferred_start_utc && item.preferred_end_utc ? (
                  <p className="mt-1 text-xs text-[var(--ds-text-muted)]" data-testid="waitlist-preferred-window">
                    بازه ترجیحی: {formatJalaliDateTime(item.preferred_start_utc)} –{" "}
                    {formatTehranTime(item.preferred_end_utc)}
                  </p>
                ) : null}
                {item.notes ? <p className="mt-1 text-xs text-[var(--ds-text-muted)]">{item.notes}</p> : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={waitlistStatusTone(item.status)}>{waitlistStatusLabel(item.status)}</StatusBadge>
                {can(P.waitlistManage) &&
                (item.status === "OPEN" || item.status === "CONTACTED") ? (
                  <>
                    {item.status === "OPEN" ? (
                      <Button
                        size="sm"
                        loading={busyId === item.id}
                        disabled={!!busyId || query.loading || query.refreshing}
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
                        disabled={!!busyId || query.loading || query.refreshing}
                        onClick={() => void patchEntry(item, "EXPIRED")}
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
                        disabled={!!busyId || query.loading || query.refreshing}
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
                        disabled={!!busyId || query.loading || query.refreshing}
                        onClick={() => void patchEntry(item, "CANCELLED")}
                        data-testid="waitlist-cancel"
                      >
                        بستن / لغو
                      </Button>
                    ) : null}
                    {can(P.appointmentsSchedule) && (item.status === "OPEN" || item.status === "CONTACTED") ? (
                      <Link
                        href={`/desk?patient=${item.patient_id}&service=${item.service_id}`}
                        className="ds-btn ds-btn-sm ds-btn-ghost"
                        data-testid="waitlist-book-desk"
                      >
                        نوبت در میز پذیرش
                      </Link>
                    ) : null}
                  </>
                ) : null}
                <Link
                  href={`/patients/${item.patient_id}`}
                  className="text-sm text-[var(--ds-accent)]"
                  data-testid="waitlist-patient-link"
                >
                  پرونده
                </Link>
              </div>
            </li>
          ))}
        </ul>
      )}

      {query.data && !query.error && (query.data.total ?? 0) > 0 ? (
        <Pagination
          total={query.data.total ?? query.data.items.length}
          limit={WAITLIST_PAGE_SIZE}
          offset={clampOffset(query.data.total ?? query.data.items.length, WAITLIST_PAGE_SIZE, offset)}
          onOffsetChange={setOffset}
        />
      ) : null}
    </main>
  );
}
