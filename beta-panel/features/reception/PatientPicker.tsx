"use client";
import type {Coverage} from "@/features/patients/PatientInsurance";

import {Dialog} from "@/components/ui/Dialog";
import {PatientEditForm,type Contacts} from "@/features/patients/PatientEditForm";
import type {PatientRow} from "@/features/patients/types";
import Link from "next/link";
import { useId, useState, type KeyboardEvent, type RefObject } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { useApiQuery } from "@/lib/use-api-query";
import { useSession } from "@/components/session/SessionProvider";
import { P } from "@/lib/permissions";
import { SearchField } from "@/components/forms/SearchField";
import { formatJalaliInput } from "@/lib/calendar/jalali-input";
import { DigitCounterInput } from "@/components/forms/DigitCounterInput";
import { SegmentedControl } from "@/components/forms/SegmentedControl";
import { PATIENT_SEARCH_MIN, type PatientSearchMode } from "./useDeskPatients";
const SEARCH_MODES = [
  { value: "national", label: "کد ملی", icon: "catalog", testId: "desk-search-national" },
  { value: "phone", label: "تلفن", icon: "smartphone", testId: "desk-search-phone" },
  { value: "name", label: "نام", icon: "user", testId: "desk-search-name" },
  { value: "other", label: "سایر…", testId: "desk-search-other" },
] as const;
import type { Patient } from "./types";

type Props = {
  query: string;
  searchMode: PatientSearchMode;
  onSearchModeChange: (mode: PatientSearchMode) => void;
  searchReady: boolean;
  onQueryChange: (value: string) => void;
  onSearch: () => void;
  patients: Patient[];
  searching: boolean;
  searched: boolean;
  selectedPatient: Patient | null;
  selectedLookup?: {mode: PatientSearchMode; value: string} | null;
  allowProfile: boolean;
  disabled?: boolean;
  onSelect: (patient: Patient) => void;
  onClear: () => void;
  inputRef: RefObject<HTMLInputElement | null>;
};

export function patientInitials(patient: Pick<Patient, "first_name" | "last_name">): string {
  return `${patient.first_name.charAt(0)}${patient.last_name.charAt(0)}`.trim();
}

export function birthDateLabel(birthDate: string | null): string {
  return birthDate ? formatJalaliInput(birthDate) : "ثبت نشده";
}

function PatientAvatar({ gender }: { gender?: string | null }) {
  const kind = gender?.toUpperCase() === "MALE" ? "male" : gender?.toUpperCase() === "FEMALE" ? "female" : "unknown";
  return <span className="desk-patient-avatar" aria-hidden="true" data-testid="desk-patient-avatar" data-gender={kind}>
    <svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
      {kind === "female" ? <><path d="M5.5 13V8a6.5 6.5 0 0 1 13 0v5l1.5 2h-4M8 15H4l1.5-2"/><path d="M8 8.5c2.4 0 4.7-1 6-2.5l2 2.5V10a4 4 0 0 1-8 0Z"/></> : <><circle cx="12" cy="8" r="4.3"/>{kind === "male" ? <path d="M8 7c2.2.2 4.5-1 5.7-2.5L16 7"/> : null}</>}
      <path d="M4.5 21v-1.6a5.4 5.4 0 0 1 5.4-5.4h4.2a5.4 5.4 0 0 1 5.4 5.4V21"/>
    </svg>
  </span>;
}

export function SelectedSummary({ patient, onClear, onPatientSaved, clearTestId = "selected-patient-clear", allowProfile = false, showChange = true, lookup }: { patient: Patient; onClear: () => void; onPatientSaved?: (row: Patient) => void; clearTestId?: string; allowProfile?: boolean; showChange?: boolean; lookup?: {mode:PatientSearchMode;value:string} | null }) {
  const { can } = useSession();
  const profilePath = allowProfile && patient.person_id ? `/api/v1/patients/${patient.patient_profile_id}` : null;
  const [editing,setEditing]=useState(false);
  const profile = useApiQuery<PatientRow>(profilePath, "خواندن اطلاعات بیمار ناموفق بود");
  const coverage = useApiQuery<Coverage>(profilePath ? profilePath + "/insurance" : null, "خواندن بیمه ناموفق بود");
  const details = profile.data?.patient_profile_id === patient.patient_profile_id && !profile.error ? profile.data : patient;
  const contacts=useApiQuery<Contacts>(profilePath&&can(P.patientsUpdate)?profilePath+"/contacts":null,"خواندن اطلاعات تماس ناموفق بود");
  const policy=useApiQuery<{masked:boolean}>(!profilePath&&lookup?"/api/v1/desk-policy/display/status":null);
  const typed=policy.data?.masked===false&&!policy.error?lookup?.value:lookup?.value?"****"+lookup.value.slice(-4):null;
  const phoneDisplay = details.display_phone ?? contacts.data?.phone ?? (!profilePath&&lookup?.mode==="phone"?typed:null);
  const nationalDisplay=details.display_identifier??contacts.data?.national_id??(!profilePath&&lookup?.mode==="national"?typed:null);
  const coverageLabel = !coverage.error && coverage.data ? coverage.data.coverage_status === "UNINSURED" ? "بدون بیمه" : coverage.data.insurer_name ?? "نامشخص" : null;
  if (!showChange) {
    const href = `/patients/${patient.patient_profile_id}?from=desk`;
    const name = <strong data-testid="summary-patient">{details.first_name} {details.last_name}</strong>;
    return (
      <div className="visit-patient" data-testid="selected-patient">
        <div className="visit-person">
          <PatientAvatar gender={details.gender}/>
          {profilePath ? <Link target="_blank" rel="noopener" href={href} title="پرونده بیمار" data-testid="selected-patient-profile">{name}</Link> : name}
          {profile.data && !profile.error && can(P.patientsUpdate) && <>
            <Button icon="editBox" variant="ghost" aria-label="ویرایش اطلاعات بیمار" data-tip="ویرایش اطلاعات بیمار" onClick={()=>setEditing(true)} data-testid="selected-patient-edit"/>
            <Dialog open={editing} title="ویرایش اطلاعات بیمار" onClose={()=>setEditing(false)}>
              <div className="patient-edit-grid">
            {contacts.error && <p role="alert">{contacts.error.message}</p>}
            <PatientEditForm coverage={coverage.data??undefined} contacts={contacts.data??undefined} key={profile.data.aggregate_version} patient={profile.data} canUpdate onSaved={row=>{onPatientSaved?.(row);profile.reload();contacts.reload();coverage.reload();setEditing(false);}} onStale={()=>{profile.reload();contacts.reload();coverage.reload();}}/>
            {coverage.error && <p role="alert">{coverage.error.message}</p>}
            </div>
            </Dialog>
          </>}
        </div>
        <div className="visit-facts">
          <span data-testid="summary-patient-identifier"><Icon name="user" size="sm"/>{nationalDisplay?"کد ملی":"شناسه"} <b dir="ltr">{nationalDisplay || details.masked_identifier || "—"}</b></span>
          <span data-testid="summary-patient-phone"><Icon name="smartphone" size="sm"/>تلفن <b dir="ltr">{phoneDisplay || "—"}</b></span>
          <span><Icon name="catalog" size="sm"/>پرونده <b dir="ltr">{details.dossier_number || "—"}</b></span>
          <span><Icon name="access" size="sm"/>بیمه پایه <b>{coverageLabel ?? "نامشخص"}</b></span>
          <span><Icon name="access" size="sm"/>تکمیلی <b>{coverage.error||!coverage.data?"نامشخص":coverage.data.supplementary_name??"ثبت نشده"}</b></span>
        </div>
      </div>
    );
  }
  return (
    <div className="desk-patient-summary ds-card" data-testid="selected-patient">
      <div className="desk-patient-person">
      <div className="desk-patient-identity">
        <p className="desk-patient-name" data-testid="summary-patient">{details.first_name} {details.last_name}</p>
        <div className="desk-patient-facts">
          <span className="desk-patient-fact"><Icon name="catalog" size="sm"/> پرونده: <b dir="ltr">{details.dossier_number || "—"}</b></span>
          <span className="desk-patient-fact"><Icon name="access" size="sm" />بیمه پایه {coverageLabel ?? "نامشخص"}</span>
          <span className="desk-patient-fact">تکمیلی {coverage.error||!coverage.data?"نامشخص":coverage.data.supplementary_name??"ثبت نشده"}</span>
          <span className="desk-patient-fact" data-testid="summary-patient-identifier"><Icon name="user" size="sm"/>{nationalDisplay ? <b dir="ltr">{nationalDisplay}</b> : details.masked_identifier ? <b dir="ltr">{details.masked_identifier}</b> : <span>شناسه ثبت نشده</span>}</span>
          <span className="desk-patient-fact" data-testid="summary-patient-phone"><Icon name="smartphone" size="sm"/>{lookup?.mode === "phone" ? <b dir="ltr">{phoneDisplay}</b> : phoneDisplay ? <b dir="ltr">{phoneDisplay}</b> : <span>تلفن ثبت نشده</span>}</span>
        </div>
      </div>
      </div>
      <div className="desk-patient-actions">
        {allowProfile && patient.person_id ? <Link target="_blank" rel="noopener" href={`/patients/${patient.patient_profile_id}?from=desk`} className="ds-btn ds-btn-ghost" data-testid="selected-patient-profile"><Icon name="catalog" size="sm" /> پرونده بیمار</Link> : null}
        {allowProfile && patient.person_id && can(P.patientsViewHistory) && <Link target="_blank" rel="noopener" href={`/patients/${patient.patient_profile_id}?from=desk&tab=appointments`} className="ds-btn ds-btn-ghost" data-testid="desk-history"><Icon name="calendar" size="sm"/> تاریخچه نوبت‌ها</Link>}
        {profile.data && !profile.error && can(P.patientsUpdate) && <>
          <Button icon="edit" variant="ghost" onClick={()=>setEditing(true)} data-testid="selected-patient-edit">ویرایش</Button>
          <Dialog open={editing} title="ویرایش اطلاعات بیمار" onClose={()=>setEditing(false)}>
            <div className="patient-edit-grid">
            {contacts.error && <p role="alert">{contacts.error.message}</p>}
            <PatientEditForm coverage={coverage.data??undefined} contacts={contacts.data??undefined} key={profile.data.aggregate_version} patient={profile.data} canUpdate onSaved={row=>{onPatientSaved?.(row);profile.reload();contacts.reload();coverage.reload();setEditing(false);}} onStale={()=>{profile.reload();contacts.reload();coverage.reload();}}/>
            {coverage.error && <p role="alert">{coverage.error.message}</p>}
            </div>
          </Dialog></>}
        {showChange ? <Button variant="ghost" icon="transfer" onClick={onClear} data-testid={clearTestId}>تغییر بیمار</Button> : null}
      </div>
    </div>
  );
}

export function PatientPicker({
  query,
  searchMode,
  onSearchModeChange,
  searchReady,
  onQueryChange,
  onSearch,
  patients,
  searching,
  searched,
  selectedPatient,
  selectedLookup,
  allowProfile,
  disabled = false,
  onSelect,
  onClear,
  inputRef,
}: Props) {
  const listId = useId();
  const [activeIndex, setActiveIndex] = useState(0);
  const active = patients.length ? Math.min(activeIndex, patients.length - 1) : -1;
  const term = query.trim();


  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" && patients.length) {
      event.preventDefault();
      setActiveIndex((active + 1) % patients.length);
    } else if (event.key === "ArrowUp" && patients.length) {
      event.preventDefault();
      setActiveIndex((active - 1 + patients.length) % patients.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (!disabled && active >= 0 && patients[active].is_active !== false) onSelect(patients[active]);
      else onSearch();
    }
  }

  if (selectedPatient) return <SelectedSummary key={selectedPatient.patient_profile_id} patient={selectedPatient} lookup={selectedLookup} onClear={onClear} allowProfile={allowProfile} />;
  return (
    <div className="space-y-3">
      <div className="desk-search-toolbar-area">
      <div className="desk-identification-fields" data-testid="desk-search-bar">
        {searchMode !== "other" ? <div className="desk-search-row">
          <div className="min-w-0 desk-search-input-wrap">
            {searchMode !== "name" ? <DigitCounterInput key={searchMode} kind={searchMode === "national" ? "national_id" : "phone"} localPhone={searchMode === "phone"} validateOnBlur className="desk-national-input" dir="ltr" inputRef={inputRef} disabled={disabled} data-testid="patient-search-query" aria-label={searchMode === "phone" ? "شماره تلفن" : "کد ملی"} placeholder={searchMode === "phone" ? "شماره تلفن 11 رقمی" : "کد ملی 10 رقمی"} value={query} onValueChange={onQueryChange} onKeyDown={onKeyDown} /> : <SearchField
              aria-label="نام بیمار" dir="rtl" inputRef={inputRef} disabled={disabled} data-testid="patient-search-query" role="combobox" aria-expanded={patients.length > 0} aria-controls={listId} aria-autocomplete="list" aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined} placeholder="نام یا نام خانوادگی" maxLength={120} value={query} busy={searching}
              onValueChange={value => { setActiveIndex(0); onQueryChange(value); }} onKeyDown={onKeyDown} />}
          </div>
          <Button variant="primary" data-testid="patient-search-submit" disabled={disabled || !searchReady || searching} onClick={onSearch}>جستجو</Button>
        </div> : <div className="desk-search-row desk-search-other-note">ثبت بیمار با شناسه دیگر</div>}
        <SegmentedControl animated label="روش جستجو" value={searchMode} options={SEARCH_MODES} disabled={disabled}
          onChange={value => { setActiveIndex(0); onSearchModeChange(value); }} testId="desk-search-mode" />
      </div>
      </div>

      <div aria-live="polite" className="sr-only">
        {searched ? `${patients.length} نتیجه` : ""}
      </div>

      {searching ? (
        <p className="text-sm text-[var(--ds-text-muted)]" data-testid="patient-search-loading">در حال جستجو…</p>
      ) : null}
      {searchMode === "name" && term.length > 0 && !searchReady ? <p className="ds-hint" data-testid="patient-search-incomplete">حداقل {PATIENT_SEARCH_MIN} حرف</p> : null}
      {searched && !patients.length ? (
        <p className="rounded-[var(--ds-radius-md)] bg-[var(--ds-surface-muted)] px-3 py-2 text-sm text-[var(--ds-text-muted)]" data-testid="patient-search-empty">
          بیماری با این مشخصات پیدا نشد.
        </p>
      ) : null}
      {patients.length ? (
        <ul id={listId} role="listbox" aria-label="نتایج جستجوی بیمار" className="max-h-64 space-y-1 overflow-auto" data-testid="patient-results">
          {patients.map((patient, index) => (
            <li
              key={patient.patient_profile_id}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              data-testid="patient-result"
              data-active={index === active}
              className="flex cursor-pointer items-center gap-3 rounded-[var(--ds-radius-md)] border border-transparent px-3 py-2 data-[active=true]:border-[var(--ds-primary)] data-[active=true]:bg-[var(--ds-primary-soft)] hover:bg-[var(--ds-surface-muted)]"
              onMouseEnter={() => setActiveIndex(index)}
              aria-disabled={patient.is_active === false}
              onClick={() => { if (!disabled && patient.is_active !== false) onSelect(patient); }}
            >
              <PatientAvatar gender={patient.gender} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">
                  {patient.first_name} {patient.last_name}
                </span>
                {patient.person_id && patient.birth_date ? <span className="block text-xs text-[var(--ds-text-muted)] tabular-nums">
                  تاریخ تولد: {birthDateLabel(patient.birth_date)}
                </span> : null}
              </span>
              <span className="text-xs text-[var(--ds-primary)]">{patient.is_active === false ? "غیرفعال" : "انتخاب"}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
