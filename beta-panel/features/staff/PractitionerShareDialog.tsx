"use client";

import Link from "next/link";
import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { useToast } from "@/components/feedback/Toast";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { apiJson, buildQuery } from "@/lib/api";
import { formatJalaliDateTime } from "@/lib/format/jalali";
import { normalizeInputDigits } from "@/lib/format/digits";
import { useApiQuery } from "@/lib/use-api-query";
import type { StaffRow } from "./types";
import {
  parseShareValue, previewFullCollection, shareInputValue, type ShareDiscountPolicy, type ShareKind,
} from "./practitioner-share-values";

type Rule = { service_id?: string | null; service_name?: string | null; version: number;
  rule_kind: ShareKind; rule_value: string; discount_policy: ShareDiscountPolicy; is_active: boolean; created_at_utc: string };
type Service = { id: string; service_name: string; is_active?: boolean };
const kinds = [{ value: "PERCENT_BPS", label: "درصدی" }, { value: "FIXED_IRR", label: "مبلغ ثابت" }];
const discountPolicies = [
  { value: "AFFECTS_SHARE", label: "تخفیف بر سهم درمانگر هم اثر دارد" },
  { value: "CLINIC_FUNDED", label: "تخفیف فقط از سهم کلینیک کسر شود" },
];
const number = new Intl.NumberFormat("en-US");
const toman = (value: bigint) => {
  const fraction = value % BigInt(10);
  return `${number.format(value / BigInt(10))}${fraction ? `.${fraction}` : ""}`;
};
const labelRule = (rule: Rule) => `${shareInputValue(rule.rule_kind, rule.rule_value)} ${rule.rule_kind === "PERCENT_BPS" ? "٪" : "تومان"}`;

export function PractitionerShareDialog({ staff, showReport, onClose }: { staff: StaffRow; showReport: boolean; onClose: () => void }) {
  const route = `/api/v1/finance/practitioner-shares/staff/${staff.staff_profile_id}`;
  const [service, setService] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyBefore, setHistoryBefore] = useState<number>();
  const [refresh, setRefresh] = useState(0);
  const rules = useApiQuery<{items: Rule[];effective: Rule | null}>(`${route}/rules${buildQuery({service_id:service || undefined})}`, "بارگذاری قواعد سهم ناموفق بود", refresh);
  const catalog = useApiQuery<Service[] | {items: Service[]}>("/api/v1/catalog/services", "بارگذاری خدمات ناموفق بود");
  const history = useApiQuery<{items: Rule[]; next_before_version: number | null}>(historyOpen ? `${route}/history${buildQuery({service_id:service || undefined,before_version:historyBefore})}` : null,
    "بارگذاری تاریخچه سهم ناموفق بود", refresh);
  const options = new Map((Array.isArray(catalog.data) ? catalog.data : catalog.data?.items ?? [])
    .filter(row => row.is_active !== false).map(row => [row.id, row.service_name]));
  for (const rule of rules.data?.items ?? []) if (rule.service_id && rule.service_name) options.set(rule.service_id, rule.service_name);
  const current = rules.data?.items.find(rule => (rule.service_id ?? "") === service);
  const effective = rules.data?.effective;

  return <Dialog open size="lg" title={`سهم خدمات و پورسانت · ${staff.first_name} ${staff.last_name}`} onClose={onClose} testId="practitioner-share-dialog">
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <SelectMenu label="دامنهٔ قاعده" className="min-w-52" searchable value={service}
          onChange={value => { setService(value); setHistoryBefore(undefined); }}
          options={[{value:"",label:"پیش‌فرض درمانگر"}, ...Array.from(options, ([value,label]) => ({value,label}))]} testId="share-service" />
        {showReport ? <Link className="ds-btn ds-btn-navigation" href={`/finance/shares?staff=${staff.staff_profile_id}`}>گزارش سهم درمانگر</Link> : null}
      </div>
      {rules.error || catalog.error ? <Alert>{rules.error?.message ?? catalog.error?.message}</Alert> : null}
      {rules.loading ? <p role="status" className="ds-hint">در حال دریافت قواعد…</p> : null}
      {rules.data && !rules.error ? <>
        <p className="ds-hint" data-testid="effective-share-rule">{effective
          ? `قاعدهٔ مؤثر ${labelRule(effective)} · ${effective.service_id ? "اختصاصی خدمت" : "پیش‌فرض درمانگر"}`
          : "برای این انتخاب قاعدهٔ فعالی ثبت نشده است."}</p>
        <ShareRuleForm key={`${service}:${current?.version ?? 0}`} current={current} service={service} route={route} onSaved={() => setRefresh(previous => previous + 1)} />
      </> : null}
      {(rules.data?.items.length ?? 0) > 0 ? <ul className="divide-y divide-[var(--ds-border)]">
        {rules.data?.items.map(rule => <li key={rule.service_id ?? "default"} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
          <span>{rule.service_name ?? "پیش‌فرض"} · {labelRule(rule)} · {rule.is_active ? "فعال" : "غیرفعال"}</span>
          <Button size="sm" variant="ghost" onClick={() => {setService(rule.service_id ?? "");setHistoryBefore(undefined);}}>ویرایش قاعده</Button>
        </li>)}
      </ul> : null}
      <Button size="sm" variant="subtle" aria-expanded={historyOpen} onClick={() => {setHistoryOpen(!historyOpen);setHistoryBefore(undefined);}}>تاریخچهٔ قاعده</Button>
      {historyOpen ? <div className="space-y-2" data-testid="share-history">
        {history.loading ? <p role="status" className="ds-hint">در حال دریافت تاریخچه…</p> : null}
        {history.error ? <Alert>{history.error.message}</Alert> : null}
        {history.data?.items.length === 0 ? <p className="ds-hint">سابقه‌ای ثبت نشده است.</p> : null}
        {history.data?.items.map(rule => <p key={rule.version} className="text-sm">نسخه {rule.version} · {labelRule(rule)} · {
          discountPolicies.find(option => option.value === rule.discount_policy)?.label
        } · {rule.is_active ? "فعال" : "غیرفعال"} · {formatJalaliDateTime(rule.created_at_utc)}</p>)}
        {history.data?.next_before_version ? <Button size="sm" variant="ghost" onClick={() => setHistoryBefore(history.data?.next_before_version ?? undefined)}>نسخه‌های قدیمی‌تر</Button> : null}
        {historyBefore ? <Button size="sm" variant="ghost" onClick={() => setHistoryBefore(undefined)}>آخرین نسخه‌ها</Button> : null}
      </div> : null}
    </div>
  </Dialog>;
}

function ShareRuleForm({ current, service, route, onSaved }: { current?: Rule; service: string; route: string; onSaved: () => void }) {
  const toast = useToast();
  const [kind, setKind] = useState<ShareKind>(current?.rule_kind ?? "PERCENT_BPS");
  const [value, setValue] = useState(current ? shareInputValue(current.rule_kind, current.rule_value) : "");
  const [sample, setSample] = useState("");
  const [sampleDiscount, setSampleDiscount] = useState("");
  const [discountPolicy, setDiscountPolicy] = useState<ShareDiscountPolicy>(current?.discount_policy ?? "AFFECTS_SHARE");
  const [active, setActive] = useState(current?.is_active ?? true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ok:boolean;message:string} | null>(null);
  const parsed = parseShareValue(kind, value);
  const gross = parseShareValue("FIXED_IRR", sample);
  const discount = parseShareValue("FIXED_IRR", sampleDiscount || "0");
  const payable = gross !== null && discount !== null ? gross - discount : null;
  const share = parsed !== null && gross !== null && discount !== null
    ? previewFullCollection(kind, parsed, gross, discount, discountPolicy) : null;

  async function save() {
    if (busy || parsed === null) return;
    setBusy(true);
    try {
      const result = await apiJson(`${route}/rules`, {method:"PUT",body:{service_id:service || null,rule_kind:kind,
        rule_value:Number(parsed),discount_policy:discountPolicy,is_active:active,expected_version:current?.version ?? 0},fallbackMessage:"ذخیرهٔ قاعده ناموفق بود"});
      if (result.ok) {
        toast.success("قاعدهٔ سهم ذخیره شد");
        onSaved();
      } else {
        setFeedback({ok:false,message:result.message});
        if (result.status === 412) onSaved();
      }
    } finally {setBusy(false);}
  }

  return <form className="grid items-end gap-3 border-y border-[var(--ds-border)] py-3 sm:grid-cols-2" onSubmit={event => {event.preventDefault();void save();}}>
    <SelectMenu label="نوع سهم" value={kind} options={kinds} onChange={value => {setKind(value as ShareKind);setValue("");}} disabled={busy} testId="share-kind" />
    <label className="text-sm">{kind === "PERCENT_BPS" ? "نرخ سهم (%)" : "مبلغ ثابت (تومان)"}
      <input className="ds-input mt-1" data-testid="share-value" inputMode="decimal" dir="ltr" value={value}
        onChange={event => setValue(normalizeInputDigits(event.target.value))} disabled={busy} />
    </label>
    <SelectMenu label="اثر تخفیف" value={discountPolicy} options={discountPolicies}
      onChange={value => setDiscountPolicy(value as ShareDiscountPolicy)} disabled={busy} testId="share-discount-policy" />
    <label className="text-sm">تعرفهٔ نمونه (تومان)
      <input className="ds-input mt-1" data-testid="share-sample" inputMode="decimal" dir="ltr" value={sample}
        onChange={event => setSample(normalizeInputDigits(event.target.value))} />
    </label>
    <label className="text-sm">تخفیف نمونه (تومان)
      <input className="ds-input mt-1" data-testid="share-sample-discount" inputMode="decimal" dir="ltr" value={sampleDiscount}
        onChange={event => setSampleDiscount(normalizeInputDigits(event.target.value))} />
    </label>
    {current ? <label className="flex items-center gap-2 self-center text-sm"><input type="checkbox" checked={active}
      onChange={event => setActive(event.target.checked)} disabled={busy} /> قاعده فعال باشد</label> : null}
    {sample ? <div className="space-y-1 sm:col-span-2" data-testid="share-preview">
      <p className="ds-hint">نمونهٔ فرضی وصول کامل، بدون ذی‌نفع دیگر</p>
      {payable !== null && share !== null && active ? <p className="tabular-nums">سهم درمانگر {toman(share)} تومان · {
        payable >= share ? `سهم کلینیک ${toman(payable - share)} تومان` : `کسری تأمین کلینیک ${toman(share - payable)} تومان`
      }</p>
        : <p className="ds-hint">{!active ? "این قاعده غیرفعال است." : "برای ارقام فعلی، پیش‌نمایش دقیق به ریال در دسترس نیست."}</p>}
    </div> : null}
    {feedback ? <div className="sm:col-span-2"><Alert tone={feedback.ok ? "ok" : "danger"}>{feedback.message}</Alert></div> : null}
    <Button className="justify-self-start" type="submit" disabled={parsed === null || busy} loading={busy} data-testid="share-save">ذخیرهٔ قاعده</Button>
  </form>;
}
