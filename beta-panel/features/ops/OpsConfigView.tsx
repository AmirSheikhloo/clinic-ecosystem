"use client";

import { Alert } from "@/components/feedback/Alert";
import { EmptyState } from "@/components/feedback/EmptyState";
import { SearchableCombobox } from "@/components/forms/SearchableCombobox";
import { useSession } from "@/components/session/SessionProvider";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { CourseTemplatesStub } from "@/features/courses/CourseTemplatesStub";
import { apiJson } from "@/lib/api";
import { tehranLocalToUtcIso, tehranTodayYmd } from "@/lib/client";
import { formatCount } from "@/lib/format/numbers";
import { inventoryLotStatusFa } from "@/lib/format/operational-status";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { FormEvent, useMemo, useState } from "react";

type DeptList = { items: { id: string; department_code: string; department_name: string; is_active: boolean }[] };
type InvList = { items: { id: string; item_code: string; item_name: string; quantity_on_hand: number }[] };
type LotList = {
  items: Array<{
    id: string;
    item_id: string;
    item_code: string;
    lot_code: string;
    lot_status: string;
    quantity_on_hand: number;
    expires_on: string | null;
    last_write_off_movement_id?: string | null;
  }>;
};
type EligList = {
  items: {
    id: string;
    service_name: string;
    practitioner_mapping_id: string;
    practitioner_name?: string | null;
    is_active: boolean;
  }[];
  available_mappings?: {
    practitioner_mapping_id: string;
    bookable_resource_id: string;
    practitioner_name?: string | null;
  }[];
};
type ServiceList =
  | { items?: Array<{ id: string; service_name: string; is_active?: boolean }> }
  | Array<{ id: string; service_name: string; is_active?: boolean }>;

const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function OpsConfigView() {
  const { can, status } = useSession();
  const [refresh, setRefresh] = useState(0);
  const canInventory = can(P.inventoryView) || can(P.inventoryAdjust);
  const canAny =
    can(P.departmentsView) ||
    can(P.departmentsManage) ||
    can(P.eligibilityManage) ||
    canInventory ||
    can(P.coursesView) ||
    can(P.coursesManage) ||
    can(P.onlineClosureManage);
  const depts = useApiQuery<DeptList>(
    status === "ready" && (can(P.departmentsView) || can(P.departmentsManage))
      ? "/api/v1/ops/departments"
      : null,
    "بارگذاری بخش‌ها ناموفق بود",
    refresh,
  );
  const elig = useApiQuery<EligList>(
    status === "ready" && can(P.eligibilityManage) ? "/api/v1/ops/eligibility" : null,
    "بارگذاری صلاحیت‌ها ناموفق بود",
    refresh,
  );
  const inv = useApiQuery<InvList>(
    status === "ready" && canInventory ? "/api/v1/ops/inventory/items" : null,
    "بارگذاری انبار ناموفق بود",
    refresh,
  );
  const lots = useApiQuery<LotList>(
    status === "ready" && canInventory ? "/api/v1/ops/inventory/lots" : null,
    "بارگذاری لات‌ها ناموفق بود",
    refresh,
  );
  const services = useApiQuery<ServiceList>(
    status === "ready" && (can(P.onlineClosureManage) || can(P.eligibilityManage))
      ? "/api/v1/catalog/services"
      : null,
    "بارگذاری خدمات ناموفق بود",
  );
  const reminderHealth = useApiQuery<{
    pending_jobs: number;
    synthetic_deliveries: number;
    real_sms_enabled: boolean;
    real_bot_enabled: boolean;
  }>(
    status === "ready" && (can(P.coursesView) || can(P.coursesManage))
      ? "/api/v1/courses/health/synthetic-reminders"
      : null,
    "بارگذاری وضعیت یادآوری مصنوعی ناموفق بود",
    refresh,
  );
  const serviceOptions = useMemo(() => {
    const raw = services.data;
    const items = Array.isArray(raw) ? raw : (raw?.items ?? []);
    return items
      .filter((s) => s.is_active !== false)
      .map((s) => ({ value: s.id, label: s.service_name }));
  }, [services.data]);
  const [invError, setInvError] = useState<string | null>(null);
  const [lotBusyId, setLotBusyId] = useState<string | null>(null);
  /** Last successful write-off movement id per lot — enables an authorized return without inventing ids. */
  const [lastWriteOffByLot, setLastWriteOffByLot] = useState<Record<string, string>>({});
  const [deptCode, setDeptCode] = useState("");
  const [deptName, setDeptName] = useState("");
  const [deptBusy, setDeptBusy] = useState(false);
  const [deptMsg, setDeptMsg] = useState<string | null>(null);
  const [closureServiceId, setClosureServiceId] = useState("");
  const [closureDate, setClosureDate] = useState(() => tehranTodayYmd());
  const [closureStart, setClosureStart] = useState("09:00");
  const [closureEnd, setClosureEnd] = useState("12:00");
  const [closureReason, setClosureReason] = useState("");
  const [closureBusy, setClosureBusy] = useState(false);
  const [closureMsg, setClosureMsg] = useState<string | null>(null);
  const [closureError, setClosureError] = useState<string | null>(null);
  const [eligMappingId, setEligMappingId] = useState("");
  const [eligServiceId, setEligServiceId] = useState("");
  const [eligActive, setEligActive] = useState(true);
  const [eligBusy, setEligBusy] = useState(false);
  const [eligMsg, setEligMsg] = useState<string | null>(null);
  const mappingOptions = useMemo(() => {
    const seen = new Map<string, string>();
    const labelFor = (id: string, name?: string | null) =>
      name?.trim() || `نگاشت درمانگر ${id.slice(0, 8)}`;
    for (const row of elig.data?.available_mappings ?? []) {
      seen.set(row.practitioner_mapping_id, labelFor(row.practitioner_mapping_id, row.practitioner_name));
    }
    // Fall back to linked rows when available_mappings is empty (older API).
    for (const row of elig.data?.items ?? []) {
      if (!seen.has(row.practitioner_mapping_id)) {
        seen.set(row.practitioner_mapping_id, labelFor(row.practitioner_mapping_id, row.practitioner_name));
      }
    }
    return [...seen.entries()].map(([id, label]) => ({ value: id, label }));
  }, [elig.data]);

  if (status === "loading") return <PageSkeleton />;
  if (!canAny) {
    return (
      <main data-testid="ops-page">
        <PageHeader title="پیکربندی عملیات" description="دسترسی ندارید." />
        <EmptyState title="دسترسی ندارید" description="مجوز بخش‌ها، صلاحیت، انبار یا بستن ظرفیت آنلاین لازم است." />
      </main>
    );
  }

  async function createDepartment(event: FormEvent) {
    event.preventDefault();
    if (!can(P.departmentsManage) || deptBusy) return;
    if (!deptCode.trim() || !deptName.trim()) {
      setDeptMsg("کد و نام بخش الزامی است");
      return;
    }
    setDeptBusy(true);
    setDeptMsg(null);
    const result = await apiJson("/api/v1/ops/departments", {
      method: "POST",
      body: { department_code: deptCode.trim(), department_name: deptName.trim() },
      fallbackMessage: "ایجاد بخش ناموفق بود",
    });
    setDeptBusy(false);
    if (!result.ok) {
      setDeptMsg(result.message);
      return;
    }
    setDeptCode("");
    setDeptName("");
    setDeptMsg("بخش ایجاد شد");
    setRefresh((v) => v + 1);
  }

  async function upsertEligibility(event: FormEvent) {
    event.preventDefault();
    if (!can(P.eligibilityManage) || eligBusy) return;
    if (!eligMappingId || !eligServiceId) {
      setEligMsg("انتخاب نگاشت درمانگر و خدمت الزامی است");
      return;
    }
    setEligBusy(true);
    setEligMsg(null);
    const result = await apiJson("/api/v1/ops/eligibility", {
      method: "POST",
      body: {
        practitioner_mapping_id: eligMappingId,
        service_id: eligServiceId,
        is_active: eligActive,
      },
      fallbackMessage: "ثبت صلاحیت ناموفق بود",
    });
    setEligBusy(false);
    if (!result.ok) {
      setEligMsg(result.message);
      return;
    }
    setEligMsg(eligActive ? "صلاحیت فعال شد" : "صلاحیت غیرفعال شد");
    setRefresh((v) => v + 1);
  }

  async function createOnlineClosure(event: FormEvent) {
    event.preventDefault();
    if (!can(P.onlineClosureManage) || closureBusy) return;
    if (!closureServiceId) {
      setClosureError("انتخاب خدمت الزامی است");
      setClosureMsg(null);
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(closureDate)) {
      setClosureError("تاریخ باید به صورت YYYY-MM-DD باشد");
      setClosureMsg(null);
      return;
    }
    if (!HH_MM.test(closureStart) || !HH_MM.test(closureEnd)) {
      setClosureError("ساعت شروع و پایان باید به صورت HH:MM باشد");
      setClosureMsg(null);
      return;
    }
    if (!closureReason.trim()) {
      setClosureError("دلیل بستن الزامی است");
      setClosureMsg(null);
      return;
    }
    const startsAtUtc = tehranLocalToUtcIso(`${closureDate}T${closureStart}`);
    const endsAtUtc = tehranLocalToUtcIso(`${closureDate}T${closureEnd}`);
    if (endsAtUtc <= startsAtUtc) {
      setClosureError("پایان باید بعد از شروع باشد");
      setClosureMsg(null);
      return;
    }
    setClosureBusy(true);
    setClosureError(null);
    setClosureMsg(null);
    const result = await apiJson("/api/v1/ops/online-closures", {
      method: "POST",
      body: {
        service_id: closureServiceId,
        closure_date: closureDate,
        starts_at_utc: startsAtUtc,
        ends_at_utc: endsAtUtc,
        reason: closureReason.trim(),
      },
      fallbackMessage: "ثبت بستن ظرفیت آنلاین ناموفق بود",
    });
    setClosureBusy(false);
    if (!result.ok) {
      setClosureError(result.message);
      return;
    }
    setClosureReason("");
    setClosureMsg("بستن موقت ظرفیت آنلاین در سامانه ثبت شد.");
  }

  return (
    <main className="space-y-8" data-testid="ops-page">
      <PageHeader
        title="پیکربندی عملیات"
        description="حداقل پیکربندی لازم برای چهار فضای کاری: بخش‌ها، صلاحیت خدمت، و انبار."
        actions={
          <Button variant="ghost" icon="refresh" onClick={() => setRefresh((v) => v + 1)}>
            به‌روزرسانی
          </Button>
        }
      />
      {depts.error || elig.error || inv.error || services.error ? (
        <Alert>{depts.error?.message || elig.error?.message || inv.error?.message || services.error?.message}</Alert>
      ) : null}

      {can(P.departmentsView) || can(P.departmentsManage) ? (
        <section data-testid="ops-departments">
          <h2 className="ds-section-title mb-3">بخش‌ها</h2>
          {can(P.departmentsManage) ? (
            <form className="ds-card mb-3 grid gap-3 p-4 sm:grid-cols-[1fr_1fr_auto]" onSubmit={(e) => void createDepartment(e)} data-testid="ops-dept-create">
              <label className="text-sm">
                کد بخش
                <input className="ds-input mt-1" value={deptCode} onChange={(e) => setDeptCode(e.target.value)} data-testid="ops-dept-code" />
              </label>
              <label className="text-sm">
                نام بخش
                <input className="ds-input mt-1" value={deptName} onChange={(e) => setDeptName(e.target.value)} data-testid="ops-dept-name" />
              </label>
              <div className="flex items-end">
                <Button
                  type="submit"
                  loading={deptBusy}
                  disabled={deptBusy || !deptCode.trim() || !deptName.trim()}
                  title={!deptCode.trim() || !deptName.trim() ? "کد و نام بخش الزامی است" : undefined}
                  data-testid="ops-dept-submit"
                >
                  افزودن بخش
                </Button>
              </div>
              {deptMsg ? <p className="sm:col-span-3 text-sm" data-testid="ops-dept-msg">{deptMsg}</p> : null}
            </form>
          ) : null}
          <ul className="space-y-2">
            {(depts.data?.items ?? []).map((d) => (
              <li key={d.id} className="ds-card px-4 py-3 text-sm">
                <span className="font-medium">{d.department_name}</span>
                <span className="ms-2 text-[var(--ds-text-muted)] tabular-nums">{d.department_code}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {can(P.eligibilityManage) ? (
        <section data-testid="ops-eligibility" className="space-y-3">
          <h2 className="ds-section-title mb-3">صلاحیت کارکنان به خدمت</h2>
          <p className="ds-hint mb-2">{formatCount(elig.data?.items.length ?? 0)} پیوند ثبت‌شده</p>
          {mappingOptions.length === 0 ? (
            <p className="ds-hint" data-testid="ops-elig-empty-hint">
              هنوز نگاشت درمانگر در سامانه نیست؛ پس از ایجاد پروفایل درمانگر می‌توان صلاحیت خدمت را ثبت کرد.
            </p>
          ) : (
            <form
              className="ds-card grid gap-3 p-4 sm:grid-cols-2"
              onSubmit={(e) => void upsertEligibility(e)}
              data-testid="ops-elig-form"
            >
              <SearchableCombobox
                label="نگاشت درمانگر"
                options={mappingOptions}
                value={eligMappingId}
                onChange={setEligMappingId}
                testId="ops-elig-mapping"
                required
              />
              <SearchableCombobox
                label="خدمت"
                options={serviceOptions}
                value={eligServiceId}
                onChange={setEligServiceId}
                testId="ops-elig-service"
                required
              />
              <label className="flex items-center gap-2 text-sm sm:col-span-2">
                <input
                  type="checkbox"
                  checked={eligActive}
                  onChange={(e) => setEligActive(e.target.checked)}
                  data-testid="ops-elig-active"
                />
                صلاحیت فعال باشد
              </label>
              <div className="sm:col-span-2">
                <Button
                  type="submit"
                  loading={eligBusy}
                  disabled={eligBusy || !eligMappingId || !eligServiceId}
                  title={!eligMappingId || !eligServiceId ? "نگاشت درمانگر و خدمت الزامی است" : undefined}
                  data-testid="ops-elig-submit"
                >
                  ثبت یا به‌روزرسانی صلاحیت
                </Button>
              </div>
              {eligMsg ? <p className="sm:col-span-2 text-sm" data-testid="ops-elig-msg">{eligMsg}</p> : null}
            </form>
          )}
          <ul className="max-h-64 space-y-1 overflow-auto text-sm">
            {(elig.data?.items ?? []).slice(0, 40).map((e) => (
              <li key={e.id} className="rounded border border-[var(--ds-border)] px-3 py-2">
                {e.service_name} · {e.practitioner_name?.trim() || "درمانگر"} ·{" "}
                {e.is_active ? "فعال" : "غیرفعال"}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {can(P.onlineClosureManage) ? (
        <section data-testid="ops-closures" className="space-y-3">
          <h2 className="ds-section-title mb-3">بستن موقت ظرفیت آنلاین</h2>
          <p className="ds-hint">
            ثبت بستن موقت برای یک خدمت در بازهٔ زمانی مشخص (تقویم تهران). این فرم فقط رکورد بستن را در سامانه ذخیره می‌کند.
          </p>
          {closureError ? <Alert testId="ops-closure-error">{closureError}</Alert> : null}
          {closureMsg ? (
            <Alert tone="ok" testId="ops-closure-msg">
              {closureMsg}
            </Alert>
          ) : null}
          <form
            className="ds-card grid gap-3 p-4 sm:grid-cols-2"
            onSubmit={(e) => void createOnlineClosure(e)}
            data-testid="ops-closure-create"
          >
            <div className="sm:col-span-2">
              <SearchableCombobox
                label="خدمت"
                options={serviceOptions}
                value={closureServiceId}
                onChange={setClosureServiceId}
                testId="ops-closure-service"
                required
              />
            </div>
            <label className="text-sm">
              تاریخ (تهران، YYYY-MM-DD)
              <input
                type="date"
                className="ds-input mt-1"
                value={closureDate}
                onChange={(e) => setClosureDate(e.target.value)}
                data-testid="ops-closure-date"
                required
              />
            </label>
            <label className="text-sm">
              دلیل
              <input
                className="ds-input mt-1"
                value={closureReason}
                onChange={(e) => setClosureReason(e.target.value)}
                maxLength={200}
                data-testid="ops-closure-reason"
                required
              />
            </label>
            <label className="text-sm">
              شروع (HH:MM تهران)
              <input
                type="time"
                className="ds-input mt-1"
                value={closureStart}
                onChange={(e) => setClosureStart(e.target.value)}
                data-testid="ops-closure-start"
                required
              />
            </label>
            <label className="text-sm">
              پایان (HH:MM تهران)
              <input
                type="time"
                className="ds-input mt-1"
                value={closureEnd}
                onChange={(e) => setClosureEnd(e.target.value)}
                data-testid="ops-closure-end"
                required
              />
            </label>
            <div className="sm:col-span-2 flex items-end">
              <Button
                type="submit"
                loading={closureBusy}
                disabled={
                  closureBusy ||
                  !closureServiceId ||
                  !closureDate.trim() ||
                  !closureReason.trim() ||
                  !closureStart ||
                  !closureEnd
                }
                title={
                  !closureServiceId ||
                  !closureDate.trim() ||
                  !closureReason.trim() ||
                  !closureStart ||
                  !closureEnd
                    ? "خدمت، تاریخ، بازهٔ زمانی و دلیل الزامی است"
                    : undefined
                }
                data-testid="ops-closure-submit"
              >
                ثبت بستن ظرفیت
              </Button>
            </div>
          </form>
        </section>
      ) : null}

      {can(P.coursesView) || can(P.coursesManage) ? (
        <section className="ds-card space-y-2 p-4" data-testid="synthetic-reminders-health">
          <h2 className="ds-section-title">یادآوری جلسات (سینک مصنوعی)</h2>
          <p className="ds-hint">فقط شمارنده‌های داخلی آزمایشی — ارسال پیامک یا ربات واقعی فعال نیست.</p>
          {reminderHealth.error ? <Alert>{reminderHealth.error.message}</Alert> : null}
          {reminderHealth.data ? (
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              <div className="flex justify-between gap-2">
                <dt>کارهای در صف</dt>
                <dd className="tabular-nums" data-testid="reminder-pending">{formatCount(reminderHealth.data.pending_jobs)}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt>تحویل مصنوعی ثبت‌شده</dt>
                <dd className="tabular-nums" data-testid="reminder-deliveries">{formatCount(reminderHealth.data.synthetic_deliveries)}</dd>
              </div>
              <div className="flex justify-between gap-2 sm:col-span-2">
                <dt>پیامک / ربات زنده</dt>
                <dd data-testid="reminder-live-flags">
                  {reminderHealth.data.real_sms_enabled || reminderHealth.data.real_bot_enabled ? "فعال" : "غیرفعال"}
                </dd>
              </div>
            </dl>
          ) : null}
        </section>
      ) : null}
      <CourseTemplatesStub />

      {canInventory ? (
        <section data-testid="ops-inventory" className="space-y-3">
          <h2 className="ds-section-title mb-3">انبار و FEFO</h2>
          {invError ? <Alert>{invError}</Alert> : null}
          <ul className="space-y-2">
            {(inv.data?.items ?? []).map((item) => (
              <li key={item.id} className="ds-card flex justify-between px-4 py-3 text-sm">
                <span>
                  {item.item_name} <span className="text-[var(--ds-text-muted)]">({item.item_code})</span>
                </span>
                <span className="tabular-nums">{formatCount(item.quantity_on_hand)}</span>
              </li>
            ))}
          </ul>
          <ul className="space-y-2" data-testid="ops-lots">
            {(lots.data?.items ?? []).slice(0, 40).map((lot) => (
              <li key={lot.id} className="ds-card flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <span>
                  {lot.item_code} / {lot.lot_code} · {inventoryLotStatusFa(lot.lot_status)}
                  {lot.expires_on ? ` · انقضا ${lot.expires_on}` : ""} · موجودی {formatCount(lot.quantity_on_hand)}
                </span>
                {can(P.inventoryAdjust) && lot.lot_status === "AVAILABLE" && lot.quantity_on_hand > 0 ? (
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={lotBusyId === lot.id}
                    title={lotBusyId === lot.id ? "در حال ثبت…" : undefined}
                    onClick={async () => {
                      if (lotBusyId) return;
                      setLotBusyId(lot.id);
                      setInvError(null);
                      const result = await apiJson<{ id: string }>("/api/v1/ops/inventory/write-off", {
                        method: "POST",
                        body: {
                          item_id: lot.item_id,
                          lot_id: lot.id,
                          quantity: 1,
                          reason_code: "DEMO_WO",
                        },
                      });
                      setLotBusyId(null);
                      if (!result.ok) {
                        setInvError(result.message);
                        return;
                      }
                      setLastWriteOffByLot((prev) => ({ ...prev, [lot.id]: result.data.id }));
                      setRefresh((v) => v + 1);
                    }}
                    data-testid="lot-write-off"
                  >
                    خروج از رده 1 واحد
                  </Button>
                ) : null}
                {can(P.inventoryAdjust) &&
                (lastWriteOffByLot[lot.id] || lot.last_write_off_movement_id) ? (
                  <Button
                    size="sm"
                    variant="subtle"
                    disabled={lotBusyId === lot.id}
                    title={lotBusyId === lot.id ? "در حال ثبت…" : undefined}
                    onClick={async () => {
                      const original =
                        lastWriteOffByLot[lot.id] || lot.last_write_off_movement_id || null;
                      if (!original || lotBusyId) return;
                      setLotBusyId(lot.id);
                      setInvError(null);
                      const result = await apiJson("/api/v1/ops/inventory/return", {
                        method: "POST",
                        body: {
                          item_id: lot.item_id,
                          lot_id: lot.id,
                          original_movement_id: original,
                          quantity: 1,
                          disposition: "REUSABLE",
                          reason_code: "DEMO_RETURN",
                        },
                      });
                      setLotBusyId(null);
                      if (!result.ok) {
                        setInvError(result.message);
                        return;
                      }
                      setLastWriteOffByLot((prev) => {
                        const next = { ...prev };
                        delete next[lot.id];
                        return next;
                      });
                      setRefresh((v) => v + 1);
                    }}
                    data-testid="lot-return"
                  >
                    برگشت آخرین خروج
                  </Button>
                ) : null}
                {can(P.inventoryAdjust) && lot.lot_status === "AVAILABLE" ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={lotBusyId === lot.id}
                    title={lotBusyId === lot.id ? "در حال ثبت…" : undefined}
                    onClick={async () => {
                      if (lotBusyId) return;
                      setLotBusyId(lot.id);
                      setInvError(null);
                      const result = await apiJson("/api/v1/ops/inventory/quarantine", {
                        method: "POST",
                        body: { item_id: lot.item_id, lot_id: lot.id, reason_code: "DEMO_Q" },
                      });
                      setLotBusyId(null);
                      if (!result.ok) {
                        setInvError(result.message);
                        return;
                      }
                      setRefresh((v) => v + 1);
                    }}
                    data-testid="lot-quarantine"
                  >
                    قرنطینه
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}
