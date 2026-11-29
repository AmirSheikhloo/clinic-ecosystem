"use client";

import Link from "next/link";
import { FormEvent, useMemo, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { EmptyState } from "@/components/feedback/EmptyState";
import { useSession } from "@/components/session/SessionProvider";
import { SearchableCombobox } from "@/components/forms/SearchableCombobox";
import { SelectField } from "@/components/forms/SelectField";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { apiJson, buildQuery } from "@/lib/api";
import { formatCount } from "@/lib/format/numbers";
import { waitlistStatusLabel, waitlistStatusTone } from "@/lib/format/status";
import { P } from "@/lib/permissions";
import { normalizeInputDigits } from "@/lib/format/digits";
import { useApiQuery } from "@/lib/use-api-query";
import { useDebouncedValue } from "@/lib/use-debounced";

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

type WaitlistResponse = { items: WaitlistItem[]; limit: number; offset: number };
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
  { value: "", label: "همه (غیر از بسته)" },
] as const;

/**
 * Future waitlist workspace — create / contact / cancel within ACR waitlist contract.
 * Booking conversion has no dedicated API; desk deep-link is the authorized path.
 */
export function WaitlistView() {
  const { can, status } = useSession();
  const [refresh, setRefresh] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("OPEN");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search.trim(), 200);

  const [showCreate, setShowCreate] = useState(false);
  const [patientQuery, setPatientQuery] = useState("");
  const debouncedPatientQ = useDebouncedValue(patientQuery.trim(), 250);
  const [selectedPatient, setSelectedPatient] = useState<PatientHit | null>(null);
  const [serviceId, setServiceId] = useState("");
  const [priority, setPriority] = useState(100);
  const [notes, setNotes] = useState("");
  const [creating, setCreating] = useState(false);

  const allowed = can(P.waitlistView) || can(P.waitlistManage);
  const listPath =
    status === "ready" && allowed
      ? `/api/v1/waitlist/entries${buildQuery({
          limit: 50,
          status: statusFilter || undefined,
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

  const filteredItems = useMemo(() => {
    const items = query.data?.items ?? [];
    if (!debouncedSearch) return items;
    const q = debouncedSearch.toLowerCase();
    return items.filter(
      (item) =>
        item.patient_name.toLowerCase().includes(q) ||
        item.service_name.toLowerCase().includes(q) ||
        (item.notes ?? "").toLowerCase().includes(q),
    );
  }, [query.data?.items, debouncedSearch]);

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
    if (!can(P.waitlistManage)) return;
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
    setPriority(100);
    setStatusFilter("OPEN");
    setRefresh((v) => v + 1);
  }

  return (
    <main className="space-y-6" data-testid="waitlist-page">
      <PageHeader
        title="لیست انتظار آینده"
        description="بیماران در صف انتظار برای نوبت آینده؛ اتاق انتظار فیزیکی از نوبت‌های «حضور ثبت‌شده» است. تبدیل خودکار به نوبت در قرارداد فعلی وجود ندارد — از میز پذیرش استفاده کنید."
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
                hint={selectedPatient ? `${selectedPatient.first_name} ${selectedPatient.last_name}` : "حداقل ۲ حرف جستجو کنید"}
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
              اولویت (۱–۱۰۰۰، کمتر = زودتر)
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
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          {STATUS_FILTERS.map((s) => (
            <option key={s.value || "all"} value={s.value}>
              {s.label}
            </option>
          ))}
        </SelectField>
        <label className="text-sm">
          جستجو در نتایج
          <input
            className="ds-input mt-1"
            value={search}
            onChange={(e) => setSearch(normalizeInputDigits(e.target.value))}
            placeholder="نام بیمار یا خدمت"
            data-testid="waitlist-search"
          />
        </label>
      </div>

      {!query.loading && filteredItems.length === 0 ? (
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
          {filteredItems.map((item) => (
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
                {item.notes ? <p className="mt-1 text-xs text-[var(--ds-text-muted)]">{item.notes}</p> : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={waitlistStatusTone(item.status)}>{waitlistStatusLabel(item.status)}</StatusBadge>
                {can(P.waitlistManage) &&
                (item.status === "OPEN" || item.status === "CONTACTED" || item.status === "EXPIRED") ? (
                  <>
                    {item.status === "OPEN" ? (
                      <Button
                        size="sm"
                        loading={busyId === item.id}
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
                        onClick={() => void patchEntry(item, "EXPIRED")}
                        data-testid="waitlist-expire"
                      >
                        منقضی
                      </Button>
                    ) : null}
                    {item.status === "EXPIRED" || item.status === "CONTACTED" ? (
                      <Button
                        size="sm"
                        variant="subtle"
                        loading={busyId === item.id}
                        onClick={() => void patchEntry(item, "OPEN")}
                        data-testid="waitlist-reopen"
                      >
                        بازگشایی
                      </Button>
                    ) : null}
                    {item.status !== "EXPIRED" ? (
                      <Button
                        size="sm"
                        variant="danger"
                        loading={busyId === item.id}
                        onClick={() => void patchEntry(item, "CANCELLED")}
                        data-testid="waitlist-cancel"
                      >
                        بستن / لغو
                      </Button>
                    ) : null}
                    {item.status === "OPEN" || item.status === "CONTACTED" ? (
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
    </main>
  );
}
