"use client";

import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { JalaliDateTimeField } from "@/components/forms/jalali/JalaliDateTimeField";
import { SearchableCombobox } from "@/components/forms/SearchableCombobox";
import { Button } from "@/components/ui/Button";
import { tehranLocalToUtcIso } from "@/lib/tehran";
import { splitLocalDateTime } from "@/lib/calendar/jalali-input";
import { useApiQuery } from "@/lib/use-api-query";
import { resourceTypeLabel, type Resource } from "@/lib/resources";
import type { Patient, RequirementsState, Service } from "./types";

type SelectionCheck = { ok: boolean; message?: string };

export type BillableItem = {
  id: string;
  item_code: string;
  item_name: string;
  unit_code: string;
  default_price_irr: number;
  is_active: boolean;
};

type Props = {
  selectedPatient: Patient | null;
  services: Service[];
  serviceId: string;
  onServiceChange: (serviceId: string) => void;
  requirementsState: RequirementsState;
  requirementsReady: boolean;
  eligibleResources: Resource[];
  allResources?: Resource[];
  selectedResourceIds: string[];
  onToggleResource: (id: string) => void;
  selectionCheck: SelectionCheck;
  neededCount: number;
  localStart: string;
  onLocalStartChange: (value: string) => void;
  durationMinutes: number;
  onDurationChange?: (minutes: number) => void;
  pendingConflicts: unknown;
  canSubmit: boolean;
  submitting: boolean;
  onSubmit: (event: FormEvent) => void;
  onAddToInvoice?: () => void;
  canAddToInvoice?: boolean;
  onSetWalkInNow?: () => void;
  queuedCount?: number;
  onSubmitGroup?: () => void;
  canSubmitGroup?: boolean;
  billableItems?: BillableItem[];
  advancedOptions?: ReactNode;
  hasAdvancedDepartments?: boolean;
  onAddPatient?: () => void;
  departmentId?: string;
  preferredPractitionerId?: string;
  onPreferredPractitionerChange?: (id: string) => void;
};


export function BookingForm(props: Props) {
  const { services, serviceId, onServiceChange, requirementsState, requirementsReady, eligibleResources,
    allResources = [], selectedResourceIds, onToggleResource, selectionCheck, localStart, onLocalStartChange,
    pendingConflicts, canSubmit, submitting, onSubmit, onAddToInvoice, canAddToInvoice, queuedCount = 0,
    preferredPractitionerId = "", onPreferredPractitionerChange, advancedOptions } = props;
  const [advanced, setAdvanced] = useState(false);
  const locked = submitting || !!pendingConflicts;
  const practitioners = useMemo(() => (requirementsReady ? eligibleResources : allResources).filter(r => r.resource_type === "PRACTITIONER" && r.is_active), [requirementsReady, eligibleResources, allResources]);
  const matrix = useApiQuery<{items: {service_id:string; provider_resource_id:string}[]}>(preferredPractitionerId || serviceId ? `/api/v1/catalog/reception-eligibility${props.departmentId ? `?department_id=${encodeURIComponent(props.departmentId)}` : ""}` : null, "بررسی سازگاری خدمات و درمانگران ناموفق بود");
  const allowedPairs = matrix.data?.items;
  const visibleServices = services.filter(s => s.is_active !== false && (!preferredPractitionerId || !!allowedPairs?.some(pair => pair.service_id === s.id && pair.provider_resource_id === preferredPractitionerId)));
  const visiblePractitioners = useMemo(()=>practitioners.filter(r => !serviceId || !!allowedPairs?.some(pair=>pair.service_id===serviceId && pair.provider_resource_id===r.id)), [practitioners, serviceId, allowedPairs]);
  const chosenPractitioners = allResources.filter(r=>r.resource_type==="PRACTITIONER" && selectedResourceIds.includes(r.id));
  const eligibilityBlocked = !!serviceId && [preferredPractitionerId,...chosenPractitioners.map(r=>r.id)].filter(Boolean).some(id=>!allowedPairs?.some(pair=>pair.service_id===serviceId && pair.provider_resource_id===id));
  const selectedPractitioner = practitioners.find(r => selectedResourceIds.includes(r.id))?.id || preferredPractitionerId;
  useEffect(() => {
    if (!requirementsReady || locked) return;
    // Select a uniquely determined required resource only. Multiple possibilities remain a real choice.
    const requirements = requirementsState.status === "ready" ? requirementsState.items : [];
    const chosen = new Set(selectedResourceIds);
    if (preferredPractitionerId) {
      if (!allowedPairs) return;
      const match = visiblePractitioners.some(r => r.id === preferredPractitionerId);
      if (!match) onPreferredPractitionerChange?.("");
      else if (!chosen.has(preferredPractitionerId)) { onToggleResource(preferredPractitionerId); return; }
    }
    for (const req of requirements) {
      const candidates = eligibleResources.filter(r => r.resource_type === req.required_resource_type && (!req.specific_resource_id || r.id === req.specific_resource_id) && (r.resource_type!=="PRACTITIONER" || visiblePractitioners.some(p=>p.id===r.id)));
      if (requirements.filter(r => r.required_resource_type === req.required_resource_type).length !== 1) continue;
      if (candidates.length === req.quantity_required) {
        const next = candidates.find(r => !chosen.has(r.id));
        if (next) { onToggleResource(next.id); return; }
      }
    }
  }, [requirementsReady, requirementsState, locked, selectedResourceIds, eligibleResources, practitioners, preferredPractitionerId, onPreferredPractitionerChange, onToggleResource, allowedPairs, visiblePractitioners]);

  const showAdvanced = !!props.hasAdvancedDepartments || (requirementsReady && requirementsState.status==="ready" && requirementsState.items.some(r=>r.required_resource_type!=="PRACTITIONER"));
  const requiresAdvanced = showAdvanced && requirementsReady && !selectionCheck.ok;
  const {date,time} = splitLocalDateTime(localStart);
  const dateLabel = date ? new Intl.DateTimeFormat("fa-IR",{calendar:"persian",numberingSystem:"latn",timeZone:"Asia/Tehran",weekday:"long",year:"numeric",month:"long",day:"numeric"}).format(new Date(tehranLocalToUtcIso(date+"T12:00"))) : "";
  return (
    <form className="desk-booking-form" aria-label="ثبت نوبت" onSubmit={event => { event.preventDefault(); if (canSubmit && queuedCount===0 && !locked && !eligibilityBlocked) onSubmit(event); }}>
      <div className="desk-booking-fields" data-testid="desk-booking-fields">
        <SearchableCombobox label="خدمت" options={visibleServices.map(s=>({value:s.id,label:s.service_name}))}
          value={serviceId} onChange={onServiceChange} required disabled={locked} testId="service-select" placeholder="انتخاب خدمت" />
        <SearchableCombobox label="درمانگر" options={visiblePractitioners.map(r=>({value:r.id,label:r.resource_name}))}
          value={selectedPractitioner} onChange={id=>{
            if (selectedPractitioner && selectedPractitioner!==id && selectedResourceIds.includes(selectedPractitioner)) onToggleResource(selectedPractitioner);
            onPreferredPractitionerChange?.(id);
            if (requirementsReady && id && id!==selectedPractitioner && !selectedResourceIds.includes(id)) onToggleResource(id);
          }} disabled={locked} testId="practitioner-combobox" placeholder="انتخاب درمانگر" />
        <JalaliDateTimeField label="زمان نوبت" testId="appointment-start" value={localStart} onChange={onLocalStartChange} required disabled={locked} compact hidePreview />
      </div>
      {showAdvanced ? <div className="desk-booking-advanced">
        <button type="button" className="desk-advanced-trigger" aria-expanded={advanced} onClick={()=>setAdvanced(v=>!v)} data-testid="desk-advanced-toggle">
          <span>تنظیمات تکمیلی نوبت</span><span aria-hidden="true" className={advanced?"desk-chevron is-open":"desk-chevron"}>⌄</span>
        </button>
        {requiresAdvanced && !advanced && selectedPractitioner ? <p className="ds-field-error" role="alert">تنظیمات الزامی این خدمت را تکمیل کنید.</p> : null}
        {advanced ? <div className="space-y-3" data-testid="desk-advanced-panel">
          {advancedOptions}
          {serviceId && requirementsReady && requirementsState.status==="ready" && requirementsState.items.some(r=>r.required_resource_type!=="PRACTITIONER") ? <fieldset className="space-y-2" data-testid="resource-fieldset" disabled={locked}>
            <legend className="ds-field-label">اتاق، تجهیزات و امکانات خدمت</legend>
            <p className="ds-hint" data-testid="requirements-summary">{requirementsState.status === "ready" ? requirementsState.items.map(req=>`${req.quantity_required} × ${resourceTypeLabel(req.required_resource_type)}`).join("، ") || "حداقل یک منبع فعال" : ""}</p>
            <div className="grid gap-2 sm:grid-cols-2">{eligibleResources.filter(r=>r.resource_type!=="PRACTITIONER").map(r=><label key={r.id} className="desk-resource-option" data-testid="resource-option" data-checked={selectedResourceIds.includes(r.id)}>
              <input type="checkbox" className="ds-check" checked={selectedResourceIds.includes(r.id)} onChange={()=>{
                if (r.id===preferredPractitionerId && selectedResourceIds.includes(r.id)) onPreferredPractitionerChange?.("");
                onToggleResource(r.id);
              }} /><span>{r.resource_name}<small>{resourceTypeLabel(r.resource_type)}</small></span>
            </label>)}</div>
            {!selectionCheck.ok ? <p className="ds-field-error">{selectionCheck.message}</p> : null}
          </fieldset> : null}
        </div> : null}
      </div> : null}
      {dateLabel && time ? <p className="desk-date-caption" data-testid="appointment-start-date-label">{dateLabel} · <b dir="ltr">{time}</b></p> : null}
      {requirementsState.status === "loading" ? <p className="ds-hint" role="status">در حال بررسی خدمت…</p> : null}
      {requirementsState.status === "error" ? <p className="ds-field-error" role="alert">{requirementsState.message}</p> : null}
      {eligibilityBlocked && !matrix.loading && !matrix.error ? <p className="ds-field-error" role="alert">درمانگر انتخاب‌شده با خدمت یا محدوده پذیرش سازگار نیست.</p> : null}
      {matrix.error ? <p className="ds-field-error" role="alert">{matrix.error.message}</p> : null}
      {!serviceId ? <p className="ds-hint" data-testid="booking-missing">برای ادامه، انتخاب خدمت الزامی است.</p> : null}
      <div className="desk-booking-footer">
        {onAddToInvoice ? <Button type="button" icon="plus" variant="primary" disabled={!canAddToInvoice || locked || eligibilityBlocked} onClick={onAddToInvoice} data-testid="add-service-line">افزودن به سبد</Button> : null}
      </div>
      <div className="desk-booking-secondary">
        <Button type="submit" variant="ghost" icon="calendar" loading={submitting && queuedCount===0} disabled={!canSubmit || queuedCount>0 || locked || eligibilityBlocked} data-testid="appointment-submit">ثبت این نوبت</Button>
        {props.onAddPatient ? <Button type="button" variant="ghost" icon="patients" onClick={props.onAddPatient} disabled={locked} data-testid="desk-add-multi-patient">افزودن بیمار دیگر</Button> : null}
      </div>
    </form>
  );
}
