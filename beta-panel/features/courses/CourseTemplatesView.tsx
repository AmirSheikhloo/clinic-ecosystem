"use client";

import { useState, type FormEvent } from "react";
import { Alert } from "@/components/feedback/Alert";
import { EmptyState } from "@/components/feedback/EmptyState";
import { useSession } from "@/components/session/SessionProvider";
import { Button } from "@/components/ui/Button";
import { SearchableCombobox } from "@/components/forms/SearchableCombobox";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { apiJson } from "@/lib/api";
import { CoursePolicyFields, validCoursePolicy, type CoursePolicy, type TemplateList, type TemplateRow } from "./course-policy";

const INITIAL: CoursePolicy = { planned_sessions: 4, interval_kind: "JALALI_CALENDAR_MONTH", interval_value: 1, reminder_lead_days: 2 };

export function CourseTemplatesView() {
  const { can, status } = useSession();
  const allowed = can(P.coursesView) || can(P.coursesManage);
  const manage = can(P.coursesManage);
  const [editing, setEditing] = useState<TemplateRow | "new" | null>(null);
  const [service, setService] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [policy, setPolicy] = useState<CoursePolicy>(INITIAL);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const intent = useIdempotencyKey();
  const query = useApiQuery<TemplateList>(status === "ready" && allowed ? "/api/v1/courses/templates" : null, "بارگذاری قالب دوره‌ها ناموفق بود");
  const services = useApiQuery<{ items?: Array<{ id: string; service_name: string; is_active?: boolean }> } | Array<{ id: string; service_name: string; is_active?: boolean }>>(
    status === "ready" && manage && editing === "new" ? "/api/v1/catalog/services" : null, "بارگذاری خدمات ناموفق بود");
  const items = Array.isArray(services.data) ? services.data : services.data?.items ?? [];
  const blocked = busy || query.loading || query.refreshing || !!query.error;
  if (!allowed) return null;

  function open(row: TemplateRow | "new") {
    setEditing(row); setError(null); setMessage(null); intent.reset();
    if (row === "new") { setService(""); setCode(""); setName(""); setPolicy(INITIAL); }
    else {
      setService(row.service_id); setCode(row.template_code); setName(row.template_name);
      setPolicy({ planned_sessions: row.planned_sessions ?? 4,
        interval_kind: row.interval_kind === "FIXED_DAYS" ? "FIXED_DAYS" : "JALALI_CALENDAR_MONTH",
        interval_value: row.interval_value ?? 1, reminder_lead_days: row.reminder_lead_days ?? 2 });
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!manage || !editing || blocked || !name.trim() || !validCoursePolicy(policy)) return;
    if (editing === "new" && (!service || !/^[A-Za-z0-9_-]{1,64}$/.test(code.trim()))) { setError("خدمت و کد معتبر قالب الزامی است"); return; }
    const body = editing === "new" ? { ...policy, service_id: service, template_code: code.trim(), template_name: name.trim() }
      : { ...policy, template_name: name.trim(), expected_version: editing.version_no };
    const path = editing === "new" ? "/api/v1/courses/templates" : `/api/v1/courses/templates/${editing.id}/versions`;
    setBusy(true); setError(null); setMessage(null);
    const result = await apiJson(path, { method: "POST", body, idempotencyKey: intent.keyFor({ path, body }), fallbackMessage: "ذخیره قالب ناموفق بود" });
    setBusy(false);
    if (!result.ok) { setError(result.message); query.reload(); return; }
    setMessage(editing === "new" ? "قالب ثبت شد" : "نسخه جدید منتشر شد"); intent.reset(); setEditing(null); query.reload();
  }
  return <section data-testid="ops-course-templates" className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="ds-section-title">قالب دوره‌های درمان</h2>
      <div className="flex gap-2">
        {manage ? <Button disabled={blocked || editing !== null} onClick={() => open("new")} data-testid="course-template-create">قالب جدید</Button> : null}
        <Button variant="ghost" icon="refresh" disabled={busy || query.refreshing} onClick={query.reload}>به‌روزرسانی</Button>
      </div>
    </div>
    <p className="ds-hint">پرداخت هر جلسه؛ انتشار نسخه جدید دوره‌های ثبت‌شده را تغییر نمی‌دهد. پیش‌پرداخت غیرفعال است.</p>
    {query.error ? <Alert>{query.error.message}</Alert> : null}
    {error ? <Alert testId="course-template-error">{error}</Alert> : null}
    {message ? <Alert tone="ok" testId="course-template-message">{message}</Alert> : null}
    {query.loading || query.refreshing ? <p role="status" className="ds-hint">در حال دریافت قالب‌ها…</p> : null}
    {editing && manage ? <form className="ds-card space-y-3 p-4" onSubmit={(e) => void submit(e)} data-testid="course-template-form">
      <h3 className="font-semibold">{editing === "new" ? "ساخت قالب" : `انتشار نسخه ${editing.version_no + 1}`}</h3>
      {editing === "new" ? <>
        {services.error ? <Alert>{services.error.message}</Alert> : null}
        <SearchableCombobox label="خدمت" options={items.filter((s) => s.is_active !== false).map((s) => ({value:s.id,label:s.service_name}))} value={service} onChange={setService} testId="course-template-service" />
        <label className="block text-sm">کد قالب<input required maxLength={64} pattern="[A-Za-z0-9_\-]+" className="ds-input mt-1" dir="ltr" value={code} onChange={(e) => setCode(e.target.value)} data-testid="course-template-code" /></label>
      </> : <p className="ds-hint">کد: {code} — خدمت قالب ثابت می‌ماند.</p>}
      <label className="block text-sm">نام قالب<input required maxLength={120} className="ds-input mt-1" value={name} onChange={(e) => setName(e.target.value)} data-testid="course-template-name" /></label>
      <CoursePolicyFields value={policy} onChange={setPolicy} disabled={busy} prefix="course-template" />
      <div className="flex gap-2"><Button type="submit" loading={busy} disabled={blocked || !name.trim() || !validCoursePolicy(policy) || (editing === "new" && (!service || !code.trim()))} data-testid="course-template-submit">{editing === "new" ? "ثبت قالب" : "انتشار نسخه"}</Button><Button variant="ghost" disabled={busy} onClick={() => setEditing(null)}>انصراف</Button></div>
    </form> : null}
    {!query.loading && !query.error && query.data?.items.length === 0 ? <EmptyState title="قالبی تعریف نشده" description={manage ? "برای شروع قالب جدید بسازید." : "قالب فعالی ثبت نشده است."} /> : null}
    {!query.error ? <ul className="space-y-2">{(query.data?.items ?? []).map((t) => <li key={t.id} className="ds-card flex flex-wrap items-center justify-between gap-2 p-4 text-sm" data-testid="course-template-row">
      <div><strong>{t.template_name}</strong><p className="ds-hint">{t.template_code} · نسخه {t.version_no} · {t.is_active ? "فعال" : "غیرفعال"}</p>
      <p>{t.planned_sessions ?? "—"} جلسه · فاصله {t.interval_value ?? "—"} {t.interval_kind === "FIXED_DAYS" ? "روز" : "ماه شمسی"} · یادآوری {t.reminder_lead_days ?? "—"} روز قبل</p>
      <p className="ds-hint">{t.billing_mode === "PAY_PER_SESSION" ? "پرداخت هر جلسه" : "قالب غیرقابل استفاده برای ثبت دوره"}</p></div>
      {manage && t.is_active && t.template_version_id && t.billing_mode === "PAY_PER_SESSION" && t.scheduling_mode === "ROLLING" ? <Button variant="subtle" disabled={blocked || editing !== null} onClick={() => open(t)} data-testid="course-template-publish">نسخه جدید</Button> : null}
    </li>)}</ul> : null}
  </section>;
}
