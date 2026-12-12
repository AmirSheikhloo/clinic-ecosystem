"use client";

import Link from "next/link";
import { useState } from "react";
import { AccessDenied } from "@/components/feedback/AccessDenied";
import { Alert } from "@/components/feedback/Alert";
import { EmptyState } from "@/components/feedback/EmptyState";
import { QueryBoundary } from "@/components/feedback/QueryBoundary";
import { JalaliDateField } from "@/components/forms/jalali/JalaliDateField";
import { useSession } from "@/components/session/SessionProvider";
import { PageHeader } from "@/components/ui/PageHeader";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { buildQuery } from "@/lib/api";
import { formatCount } from "@/lib/format/numbers";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { referralSourceLabel } from "./referral-sources";

type Report = { total: number; items: { source_code: string | null; patient_count: number }[] };

export function PatientReferralReport() {
  const { can, status } = useSession();
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const allowed = can(P.patientsViewProfile) && can(P.financeSummary);
  const validRange = !start || !end || start <= end;
  const query = useApiQuery<Report>(
    allowed && validRange ? `/api/v1/ops/referrals/summary${buildQuery({ start_date: start || undefined, end_date: end || undefined })}` : null,
    "بارگذاری گزارش منابع مراجعه ناموفق بود",
  );
  if (status === "loading") return <PageSkeleton />;
  if (!allowed) return <AccessDenied what="مشاهدهٔ گزارش منابع مراجعه" />;

  return (
    <main className="space-y-4" data-testid="patient-referral-report">
      <PageHeader title="گزارش منابع مراجعه" description="آخرین منبع اعلام‌شده برای بیماران، بر اساس تاریخ ثبت پرونده"
        actions={<Link className="ds-btn ds-btn-ghost" href="/patients">بازگشت به بیماران</Link>} />
      <section className="ds-card space-y-4 p-4" aria-label="منابع مراجعه">
        <div className="grid gap-3 sm:grid-cols-2">
          <JalaliDateField label="از تاریخ ثبت پرونده" value={start} onChange={setStart} allowClear testId="referrals-start" />
          <JalaliDateField label="تا تاریخ ثبت پرونده" value={end} onChange={setEnd} allowClear testId="referrals-end" />
        </div>
        {!validRange ? <Alert>تاریخ پایان باید برابر یا بعد از تاریخ آغاز باشد.</Alert> : (
          <QueryBoundary loading={query.loading || query.refreshing} error={query.error} onRetry={query.reload}
            deniedWhat="مشاهدهٔ گزارش منابع مراجعه">
            {query.data?.items.length ? (
              <table className="w-full text-start text-sm">
                <thead><tr className="border-b border-[var(--ds-border)]">
                  <th className="px-2 py-2 text-start" scope="col">منبع اعلام‌شده</th>
                  <th className="px-2 py-2 text-end" scope="col">تعداد پرونده</th>
                </tr></thead>
                <tbody>{query.data.items.map(item => (
                  <tr key={item.source_code ?? "UNKNOWN"} className="border-b border-[var(--ds-border)]">
                    <td className="px-2 py-2">{referralSourceLabel(item.source_code)}</td>
                    <td className="px-2 py-2 text-end tabular-nums">{formatCount(item.patient_count)}</td>
                  </tr>
                ))}</tbody>
                <tfoot><tr><th className="px-2 py-2 text-start" scope="row">جمع</th>
                  <td className="px-2 py-2 text-end tabular-nums">{formatCount(query.data.total)}</td></tr></tfoot>
              </table>
            ) : query.data ? <EmptyState title="پرونده‌ای در این بازه ثبت نشده است" /> : null}
          </QueryBoundary>
        )}
      </section>
    </main>
  );
}
