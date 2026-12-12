"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AccessDenied } from "@/components/feedback/AccessDenied";
import { EmptyState } from "@/components/feedback/EmptyState";
import { QueryBoundary } from "@/components/feedback/QueryBoundary";
import { SelectField } from "@/components/forms/SelectField";
import { useSession } from "@/components/session/SessionProvider";
import { DataTable } from "@/components/tables/DataTable";
import { PageHeader } from "@/components/ui/PageHeader";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { Pagination } from "@/components/ui/Pagination";
import { buildQuery } from "@/lib/api";
import { formatTehran } from "@/lib/client";
import { formatCount } from "@/lib/format/numbers";
import { P } from "@/lib/permissions";
import type { Page } from "@/lib/types";
import { useApiQuery } from "@/lib/use-api-query";
import {
  AUDIT_PAGE_SIZE,
  actorTypeLabel,
  operationLabel,
  targetTypeLabel,
  type AuditEntry,
} from "./types";

const TARGET_FILTERS = [
  { value: "", label: "همهٔ انواع هدف" },
  { value: "appointment", label: "نوبت" },
  { value: "patient_profile", label: "بیمار" },
  { value: "staff", label: "کارمند" },
  { value: "account", label: "حساب" },
  { value: "demo_dataset", label: "دادهٔ نمونه" },
  { value: "waitlist_entry", label: "لیست انتظار" },
  { value: "department", label: "بخش" },
  { value: "invoice", label: "صورتحساب" },
];

const OPERATION_FILTERS = [
  { value: "", label: "همهٔ عملیات" },
  { value: "patient.registered", label: "ثبت بیمار" },
  { value: "patient.updated", label: "ویرایش بیمار" },
  { value: "appointment.checked_in", label: "ثبت حضور" },
  { value: "appointment.completed", label: "اتمام نوبت" },
  { value: "appointment.cancelled", label: "لغو نوبت" },
  { value: "appointment.no_show", label: "عدم حضور" },
  { value: "appointment.rescheduled", label: "جابه‌جایی نوبت" },
  { value: "appointment.status_corrected", label: "اصلاح وضعیت" },
  { value: "staff.created", label: "ثبت کارمند" },
  { value: "account.provisioned", label: "ایجاد حساب" },
  { value: "finance.invoice_posted", label: "ثبت صورتحساب" },
  { value: "finance.receipt_recorded", label: "ثبت رسید دریافت" },
  { value: "finance.refund_recorded", label: "ثبت استرداد" },
  { value: "finance.adjustment_recorded", label: "ثبت تعدیل مالی" },
  { value: "finance.desk_checkout", label: "تسویه صندوق پذیرش" },
  { value: "finance.discount_applied", label: "اعمال تخفیف" },
  { value: "finance.print_job_recorded", label: "ثبت کار چاپ" },
  { value: "waitlist.created", label: "ثبت لیست انتظار" },
  { value: "waitlist.updated", label: "ویرایش لیست انتظار" },
  { value: "waitlist.entry_created", label: "ثبت ورودی لیست انتظار" },
  { value: "waitlist.entry_updated", label: "ویرایش ورودی لیست انتظار" },
  { value: "waitlist.entry_cancelled", label: "لغو ورودی لیست انتظار" },
  { value: "ops.department_created", label: "ایجاد بخش" },
  { value: "ops.inventory_returned", label: "بازگشت موجودی" },
  { value: "ops.inventory_written_off", label: "اسقاط موجودی" },
  { value: "ops.inventory_quarantined", label: "قرنطینه موجودی" },
];

function allowedTarget(raw: string | null): string {
  if (!raw) return "";
  return TARGET_FILTERS.some((t) => t.value === raw) ? raw : "";
}

function allowedOperation(raw: string | null): string {
  if (!raw) return "";
  return OPERATION_FILTERS.some((t) => t.value === raw) ? raw : "";
}

export function AuditView() {
  const { can, status } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const initialTarget = allowedTarget(params.get("target_type"));
  const initialOperation = allowedOperation(params.get("operation"));
  const [targetType, setTargetType] = useState(initialTarget);
  const [operation, setOperation] = useState(initialOperation);
  const [offset, setOffset] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [seenUrl, setSeenUrl] = useState(`${initialTarget}\0${initialOperation}`);
  if (seenUrl !== `${initialTarget}\0${initialOperation}`) {
    setSeenUrl(`${initialTarget}\0${initialOperation}`);
    setTargetType(initialTarget);
    setOperation(initialOperation);
    setOffset(0);
    setExpandedId(null);
  }
  const allowed = can(P.auditView);

  function writeFilters(nextTarget: string, nextOperation: string) {
    const qs = new URLSearchParams(params.toString());
    if (nextTarget) qs.set("target_type", nextTarget);
    else qs.delete("target_type");
    if (nextOperation) qs.set("operation", nextOperation);
    else qs.delete("operation");
    const encoded = qs.toString();
    router.replace(encoded ? `/audit?${encoded}` : "/audit");
  }

  const query = useApiQuery<Page<AuditEntry>>(
    allowed
      ? `/api/v1/audit/entries${buildQuery({
          limit: AUDIT_PAGE_SIZE,
          offset,
          target_type: targetType || undefined,
          operation: operation || undefined,
        })}`
      : null,
    "بارگذاری گزارش حسابرسی ناموفق بود",
    0,
    { keepPrevious: true },
  );

  if (status === "loading") return <PageSkeleton />;
  if (!allowed) return <AccessDenied what="مشاهدهٔ گزارش حسابرسی" />;

  return (
    <main className="space-y-6" data-testid="audit-page">
      <PageHeader
        title="گزارش حسابرسی"
        description="فهرست فقط‌خواندنی رویدادهای ثبت‌شده در audit_entries؛ بدون امکان ویرایش یا حذف."
      />
      <div className="flex flex-wrap items-end gap-3">
        <SelectField
          label="نوع هدف"
          data-testid="audit-target-filter"
          value={targetType}
          onChange={(event) => {
            const next = event.target.value;
            setTargetType(next);
            setOffset(0);
            setExpandedId(null);
            writeFilters(next, operation);
          }}
        >
          {TARGET_FILTERS.map((opt) => (
            <option key={opt.value || "all"} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="عملیات"
          data-testid="audit-operation-filter"
          value={operation}
          onChange={(event) => {
            const next = event.target.value;
            setOperation(next);
            setOffset(0);
            setExpandedId(null);
            writeFilters(targetType, next);
          }}
        >
          {OPERATION_FILTERS.map((opt) => (
            <option key={opt.value || "all-ops"} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </SelectField>
      </div>
      <QueryBoundary
        loading={query.loading && !query.data}
        error={query.error}
        deniedWhat="مشاهدهٔ گزارش حسابرسی"
        onRetry={query.reload}
      >
        {query.data && (
          <>
            <DataTable
              rowTestId="audit-row"
              rows={query.data.items}
              rowKey={(row) => row.id}
              empty={<EmptyState icon="list" title="رویدادی برای نمایش نیست" />}
              columns={[
                {
                  key: "when",
                  header: "زمان",
                  className: "tabular-nums whitespace-nowrap",
                  cell: (r) => formatTehran(r.created_at_utc),
                },
                {
                  key: "operation",
                  header: "عملیات",
                  cell: (r) => (
                    <span title={r.operation}>{operationLabel(r.operation)}</span>
                  ),
                },
                {
                  key: "actor",
                  header: "عامل",
                  cell: (r) => r.actor_login ?? actorTypeLabel(r.actor_type),
                },
                {
                  key: "target",
                  header: "هدف",
                  cell: (r) => (
                    <span title={r.target_id ?? undefined}>
                      {targetTypeLabel(r.target_type)}
                    </span>
                  ),
                },
                {
                  key: "details",
                  header: "جزئیات",
                  cell: (r) => (
                    <button
                      type="button"
                      className="ds-btn ds-btn-ghost ds-btn-sm"
                      data-testid="audit-details-toggle"
                      aria-expanded={expandedId === r.id}
                      onClick={() => setExpandedId((cur) => (cur === r.id ? null : r.id))}
                    >
                      {expandedId === r.id ? "بستن" : "نمایش"}
                    </button>
                  ),
                },
              ]}
            />
            {expandedId ? (
              <pre
                className="ds-card overflow-x-auto p-3 text-xs tabular-nums"
                data-testid="audit-details"
              >
                {JSON.stringify(
                  query.data.items.find((row) => row.id === expandedId)?.details ?? {},
                  null,
                  2,
                )}
              </pre>
            ) : null}
            {query.data.total > AUDIT_PAGE_SIZE && (
              <Pagination
                total={query.data.total}
                limit={AUDIT_PAGE_SIZE}
                offset={offset}
                onOffsetChange={(next) => {
                  setExpandedId(null);
                  setOffset(next);
                }}
              />
            )}
            <p className="text-sm tabular-nums text-[color:var(--ds-text-muted)]" data-testid="audit-total">
              مجموع رویدادها: {formatCount(query.data.total)}
            </p>
          </>
        )}
      </QueryBoundary>
    </main>
  );
}
