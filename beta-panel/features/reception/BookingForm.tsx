"use client";

import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { JalaliDateTimeField } from "@/components/forms/jalali/JalaliDateTimeField";
import { SearchableCombobox } from "@/components/forms/SearchableCombobox";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import {Dialog} from "@/components/ui/Dialog";
import {useSession} from "@/components/session/SessionProvider";
import {P} from "@/lib/permissions";
import {tehranTodayYmd} from "@/lib/tehran";
import {VisitClock} from "./VisitClock";
import {DeskCoursePicker,resolveCourse} from "./DeskCoursePicker";
import type {VisitExtras,DeskCourse,Availability} from "./types";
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
  onAddToInvoice?: (extra:VisitExtras) => void;
  initial?:VisitExtras;
  canAddToInvoice?: boolean;
  onSetWalkInNow?: () => void;
  queuedCount?: number;
  onSubmitGroup?: () => void;
  canSubmitGroup?: boolean;
  billableItems?: BillableItem[];
  advancedOptions?: ReactNode;
  consumables?: ReactNode;
  hasAdvancedDepartments?: boolean;
  departmentBlocked?: boolean;
  waitlistConversion?: boolean;
  editing?: boolean;
  onCancelEdit?: () => void;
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
  const [advancedService, setAdvancedService] = useState<string | null>(null);
  const advanced = !!serviceId && advancedService === serviceId;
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

  const hasRequiredResources = requirementsReady && requirementsState.status==="ready" && requirementsState.items.some(r=>r.required_resource_type!=="PRACTITIONER");
  const showAdvanced = !!serviceId;
  const requiresAdvanced = hasRequiredResources && !selectionCheck.ok;
  const {can}=useSession();
  const [note,setNote]=useState(props.initial?.note??"");
  const [showNote,setShowNote]=useState(!!note);
  const [selected,setSelected]=useState<VisitExtras["course"]|null>(props.initial?.course);
  const [chosenTime,setChosenTime]=useState(props.editing?localStart:"");
  const [confirm,setConfirm]=useState<boolean|undefined>(props.initial?.confirmVisit);
  const [lastDay,setLastDay]=useState(tehranTodayYmd);
  const [seenService,setSeenService]=useState(serviceId);
  if(seenService!==serviceId){setSeenService(serviceId);setSelected(undefined);setChosenTime("");setNote("");setShowNote(false);setConfirm(undefined);}
  const day=localStart.slice(0,10)||lastDay;
  if(day!==lastDay)setLastDay(day);
  const provider=chosenPractitioners[0]?.id;
  const params=new URLSearchParams({day});
  if(provider)params.set("provider",provider);
  if(props.departmentId)params.set("department",props.departmentId);
  if(localStart)params.set("clock",localStart.slice(11,16));
  const availability=useApiQuery<Availability>(serviceId?`/api/v1/desk-policy/${serviceId}?${params}`:null,"بررسی برنامه خدمت ناموفق بود",0,{keepPrevious:true});
  const policy=availability.data??undefined;
  const capped=policy&&policy.mode!=="FREE";
  const canUseCourses=can(P.coursesManage)&&!props.waitlistConversion;
  const patientId=props.selectedPatient?.patient_profile_id;
  const courses=useApiQuery<{items:DeskCourse[]}>(canUseCourses&&patientId&&serviceId?`/api/v1/courses/patients/${patientId}`:null,"دریافت دوره‌ها ناموفق بود");
  const relevant=(courses.data?.items??[]).filter(c=>c.service_id===serviceId);
  const choice=resolveCourse(canUseCourses?policy:undefined,relevant,selected,day);
  const today=day===tehranTodayYmd() && can(P.appointmentsComplete) && !props.waitlistConversion;
  const slotMissing=capped&&(!chosenTime||chosenTime!==localStart||!policy.slots.some(s=>s.time===localStart.slice(11,16)&&s.available>0));
  const blocked = eligibilityBlocked || !!props.departmentBlocked || !!slotMissing || !!availability.error || availability.stale || !policy || courses.loading || !!courses.error || choice.invalid;
  const {date,time} = splitLocalDateTime(localStart);
  const dateParts = date ? new Intl.DateTimeFormat("fa-IR",{calendar:"persian",numberingSystem:"latn",timeZone:"Asia/Tehran",weekday:"long",year:"numeric",month:"long",day:"numeric"}).formatToParts(new Date(tehranLocalToUtcIso(date+"T12:00"))) : [];
  const part = (kind: string) => dateParts.find(p=>p.type===kind)?.value ?? "";
  const dateLabel = date ? `${part("weekday")}، ${part("day")} ${part("month")} ${part("year")}` : "";
  return (
    <form className="desk-booking-form" aria-label="ثبت نوبت" onSubmit={event => { event.preventDefault(); if (event.nativeEvent instanceof SubmitEvent && event.nativeEvent.submitter && props.waitlistConversion && canSubmit && queuedCount===0 && !locked && !blocked) onSubmit(event); }}>
      <div className="desk-booking-fields" data-testid="desk-booking-fields">
        <SearchableCombobox label="خدمت" options={visibleServices.map(s=>({value:s.id,label:s.service_name}))}
          value={serviceId} onChange={onServiceChange} required disabled={locked} testId="service-select" placeholder="انتخاب خدمت" />
        <SearchableCombobox label="درمانگر" options={visiblePractitioners.map(r=>({value:r.id,label:r.resource_name}))}
          value={selectedPractitioner} onChange={id=>{
            if (selectedPractitioner && selectedPractitioner!==id && selectedResourceIds.includes(selectedPractitioner)) onToggleResource(selectedPractitioner);
            onPreferredPractitionerChange?.(id);
            if (requirementsReady && id && id!==selectedPractitioner && !selectedResourceIds.includes(id)) onToggleResource(id);
          }} disabled={locked} testId="practitioner-combobox" placeholder="انتخاب درمانگر" />
        <JalaliDateTimeField label="زمان نوبت" testId="appointment-start" value={localStart} onChange={onLocalStartChange} required disabled={locked} compact hidePreview
          renderTime={(time,update)=><VisitClock value={capped&&chosenTime!==localStart?"":time} availability={policy} onChange={v=>{update(v);setChosenTime(v?day+"T"+v:"");}} disabled={locked}/>}/>
      </div>
      {showAdvanced ? <div className="desk-booking-advanced">
        <button type="button" className="desk-advanced-trigger desk-advanced-disclosure" aria-expanded={advanced} aria-controls="desk-booking-details" onClick={()=>setAdvancedService(advanced ? null : serviceId)} data-testid="desk-advanced-toggle">
          <Icon name="catalog" size="sm"/><span className="flex-1 text-start">تنظیمات تکمیلی {note.trim()?"+1":""}</span><span className="desk-advanced-caption">{advanced ? "بستن" : "نمایش"}</span><Icon name={advanced ? "minus" : "plus"} size="sm"/>
        </button>
        {requiresAdvanced && !advanced ? <p className="ds-field-error" role="alert">{selectionCheck.message ?? "منابع الزامی این خدمت را انتخاب کنید."}</p> : null}
        <Dialog open={advanced} title="تنظیمات تکمیلی مراجعه" onClose={()=>setAdvancedService(null)} footer={<Button onClick={()=>setAdvancedService(null)} data-testid="desk-details-done">بازگشت به پذیرش</Button>}><div className="space-y-3 pt-2" data-testid={advanced ? "desk-advanced-panel" : undefined}>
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
          {!props.waitlistConversion&&<div className="space-y-2">
            <Button variant="ghost" icon={showNote?"minus":"plus"} aria-expanded={showNote} onClick={()=>setShowNote(!showNote)}>توضیحات {!showNote&&note.trim()?"+1":""}</Button>
            {showNote&&<><textarea className="ds-input" style={{height:100}} aria-label="توضیحات مراجعه" maxLength={2000} value={note} onChange={e=>setNote(e.target.value)}/>
            {note&&<Button size="sm" variant="ghost" icon="trash" onClick={()=>setNote("")}>حذف متن</Button>}</>}
          </div>}
        </div></Dialog>
      </div> : null}
      {availability.error&&<p className="ds-field-error">{availability.error.message}<Button variant="ghost" onClick={availability.reload}>تلاش مجدد</Button></p>}
      {courses.error&&<p className="ds-field-error">{courses.error.message}<Button variant="ghost" onClick={courses.reload}>تلاش مجدد</Button></p>}
      {policy&&canUseCourses&&<DeskCoursePicker key={serviceId} policy={policy} courses={relevant} selection={choice} onChange={setSelected}/>}
      {today&&serviceId&&<label className="flex gap-2 items-center text-sm"><input type="checkbox" className="ds-check" checked={confirm??false} onChange={e=>setConfirm(e.target.checked)}/>مراجعه امروز انجام شده است</label>}
      {dateLabel && time && !slotMissing ? <p className="desk-date-caption desk-booking-date-summary" dir="rtl" data-testid="appointment-start-date-label"><Icon name="calendarClock" size="sm"/><span>{dateLabel}</span><span aria-hidden="true">·</span><b dir="ltr">{time}</b></p> : null}
      {requirementsState.status === "loading" ? <p className="ds-hint" role="status">در حال بررسی خدمت…</p> : null}
      {requirementsState.status === "error" ? <p className="ds-field-error" role="alert">{requirementsState.message}</p> : null}
      {eligibilityBlocked && !matrix.loading && !matrix.error ? <p className="ds-field-error" role="alert">درمانگر انتخاب‌شده مجاز به ارائه این خدمت نیست؛ خدمت یا درمانگر را تغییر دهید.</p> : null}
      {props.departmentBlocked ? <p className="ds-field-error" role="alert">بخش انتخاب‌شده برای این خدمت یا درمانگر مجاز نیست؛ بخش دیگری انتخاب کنید.</p> : null}
      {matrix.error ? <p className="ds-field-error" role="alert">{matrix.error.message}</p> : null}
      {!serviceId ? <p className="ds-hint" data-testid="booking-missing">برای ادامه، انتخاب خدمت الزامی است.</p> : null}
      {props.consumables}
      <div className="desk-booking-actions"><div className="desk-booking-footer">
        {onAddToInvoice ? <Button type="button" icon="plus" variant="primary" disabled={!canAddToInvoice || locked || blocked} onClick={()=>onAddToInvoice({...choice.extras,note:note.trim()||undefined,warning:policy?.warning,confirmVisit:today&&!!confirm})} data-testid="add-service-line">{props.editing ? "ذخیره تغییرات خدمت" : "افزودن به سبد"}</Button> : null}
        {props.editing ? <Button type="button" variant="ghost" onClick={props.onCancelEdit} data-testid="desk-cancel-line-edit">انصراف از ویرایش</Button> : null}
      </div>
      <div className="desk-booking-secondary">
        {props.waitlistConversion ? <Button type="submit" variant="primary" icon="calendar" loading={submitting} disabled={!canSubmit || queuedCount>0 || locked || blocked} data-testid="appointment-submit">تبدیل به نوبت</Button> : null}
        {props.onAddPatient ? <Button type="button" variant="ghost" icon="patients" onClick={props.onAddPatient} disabled={locked} data-testid="desk-add-multi-patient">افزودن بیمار دیگر</Button> : null}
      </div></div>
    </form>
  );
}
