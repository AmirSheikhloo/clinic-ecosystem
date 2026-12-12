"use client";

import { SelectField } from "@/components/forms/SelectField";

export type CoursePolicy = {
  planned_sessions: number;
  interval_kind: "JALALI_CALENDAR_MONTH" | "FIXED_DAYS";
  interval_value: number;
  reminder_lead_days: number;
};

export type TemplateRow = {
  id: string;
  template_version_id: string | null;
  service_id: string;
  template_code: string;
  template_name: string;
  version_no: number;
  is_active: boolean;
  can_manage?: boolean;
  planned_sessions: number | null;
  interval_kind: string | null;
  interval_value: number | null;
  reminder_lead_days: number | null;
  billing_mode: string | null;
  scheduling_mode: string | null;
};
export type TemplateList = { items: TemplateRow[]; prepaid_entitlement_enabled: boolean };

export function validCoursePolicy(p: CoursePolicy): boolean {
  return Number.isInteger(p.planned_sessions) && p.planned_sessions >= 1 && p.planned_sessions <= 100
    && ["JALALI_CALENDAR_MONTH", "FIXED_DAYS"].includes(p.interval_kind)
    && Number.isInteger(p.interval_value) && p.interval_value >= 1 && p.interval_value <= 366
    && Number.isInteger(p.reminder_lead_days) && p.reminder_lead_days >= 0 && p.reminder_lead_days <= 30;
}

export function CoursePolicyFields({value, onChange, disabled, prefix}: {
  value: CoursePolicy; onChange: (v: CoursePolicy) => void; disabled?: boolean; prefix: string;
}) {
  return <fieldset className="grid gap-3 sm:grid-cols-2" disabled={disabled}>
    <label className="text-sm">تعداد جلسات
      <input type="number" min={1} max={100} required className="ds-input mt-1" value={value.planned_sessions} onChange={(e) => onChange({...value, planned_sessions: Number(e.target.value)})} data-testid={prefix+"-planned"} />
    </label>
    <SelectField label="نوع فاصله" value={value.interval_kind} onChange={(e) => onChange({...value, interval_kind: e.target.value as CoursePolicy["interval_kind"]})} data-testid={prefix+"-interval-kind"}>
      <option value="JALALI_CALENDAR_MONTH">ماه شمسی</option><option value="FIXED_DAYS">روز</option>
    </SelectField>
    <label className="text-sm">فاصله جلسات
      <input type="number" min={1} max={366} required className="ds-input mt-1" value={value.interval_value} onChange={(e) => onChange({...value, interval_value: Number(e.target.value)})} data-testid={prefix+"-interval"} />
    </label>
    <label className="text-sm">یادآوری چند روز قبل
      <input type="number" min={0} max={30} required className="ds-input mt-1" value={value.reminder_lead_days} onChange={(e) => onChange({...value, reminder_lead_days: Number(e.target.value)})} data-testid={prefix+"-lead"} />
    </label>
  </fieldset>;
}
