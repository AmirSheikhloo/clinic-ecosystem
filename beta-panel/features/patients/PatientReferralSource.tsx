"use client";

import { useState } from "react";
import { QueryBoundary } from "@/components/feedback/QueryBoundary";
import { Alert } from "@/components/feedback/Alert";
import { useToast } from "@/components/feedback/Toast";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { apiJson } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { referralSourceLabel, referralSources } from "./referral-sources";

type Source = { source_code: string | null; version: number; can_edit: boolean };

export function PatientReferralSource({ patientId }: { patientId: string }) {
  const [open, setOpen] = useState(false);
  const route = `/api/v1/patients/${patientId}/referral-source`;
  const query = useApiQuery<Source>(open ? route : null, "بارگذاری منبع مراجعه ناموفق بود");

  return (
    <section className="ds-card p-4" data-testid="patient-referral-source">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="ds-section-title">منبع آشنایی با کلینیک</h2>
        <Button size="sm" variant="subtle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "بستن منبع مراجعه" : "مشاهدهٔ منبع مراجعه"}
        </Button>
      </div>
      {open ? (
        <div className="mt-3">
          <QueryBoundary loading={query.loading} error={query.error} onRetry={query.reload} deniedWhat="مشاهدهٔ منبع مراجعه">
            {query.data?.can_edit ? (
              <ReferralSourceForm key={query.data.version} source={query.data} route={route} onSaved={query.reload} />
            ) : query.data ? <p>{referralSourceLabel(query.data.source_code)}</p> : null}
          </QueryBoundary>
        </div>
      ) : null}
    </section>
  );
}

function ReferralSourceForm({ source, route, onSaved }: { source: Source; route: string; onSaved: () => void }) {
  const [value, setValue] = useState(source.source_code ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const toast = useToast();
  const unchanged = value === (source.source_code ?? "");

  async function save() {
    if (busy || unchanged) return;
    setBusy(true);
    setError(undefined);
    const result = await apiJson(route, {
      method: "PUT", body: { source_code: value || null, expected_version: source.version },
      fallbackMessage: "ذخیرهٔ منبع مراجعه ناموفق بود",
    });
    setBusy(false);
    if (result.ok) {
      toast.success("منبع مراجعه ذخیره شد");
      onSaved();
    } else if (result.status === 412) {
      toast.failure("منبع مراجعه تغییر کرده است. آخرین نسخه بارگذاری می‌شود.");
      onSaved();
    } else {
      setError(result.message);
    }
  }

  return (
    <form className="space-y-2" onSubmit={event => { event.preventDefault(); void save(); }}>
      <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
        <SelectMenu label="منبع اعلام‌شده توسط بیمار" value={value} options={referralSources}
          disabled={busy} onChange={setValue} testId="referral-source-select" />
        <Button type="submit" className="justify-self-start" disabled={busy || unchanged} loading={busy}>
          ذخیرهٔ منبع مراجعه
        </Button>
      </div>
      <p className="ds-hint">برای گزارش اداری ثبت می‌شود. تعرفه و محاسبات مالی مستقل‌اند.</p>
      {error ? <Alert>{error}</Alert> : null}
    </form>
  );
}
