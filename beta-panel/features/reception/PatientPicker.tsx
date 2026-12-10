"use client";

import Link from "next/link";
import { useId, useState, type KeyboardEvent, type RefObject } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { useApiQuery } from "@/lib/use-api-query";
import { SearchField } from "@/components/forms/SearchField";
import { formatJalaliInput } from "@/lib/calendar/jalali-input";
import { DigitCounterInput, digitCounterState } from "@/components/forms/DigitCounterInput";
import { SegmentedControl } from "@/components/forms/SegmentedControl";
import { PATIENT_SEARCH_MIN, type PatientSearchMode } from "./useDeskPatients";
const SEARCH_MODES = [
  { value: "national", label: "کد ملی", testId: "desk-search-national" },
  { value: "phone", label: "تلفن", testId: "desk-search-phone" },
  { value: "name", label: "نام", testId: "desk-search-name" },
  { value: "other", label: "سایر", testId: "desk-search-other" },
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
    {kind === "unknown" ? <Icon name="user" size="lg" /> : <svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      {kind === "male" ? <><path d="M8 10V7a4 4 0 0 1 8 0v3"/><path d="M8 9c2 0 4-1 5-3l3 2"/><path d="M8 10a4 4 0 0 0 8 0M4 21v-2a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v2"/></> : <><path d="M6.5 13V8a5.5 5.5 0 0 1 11 0v5l2 2h-4M8.5 15H4.5l2-2M8 9c3 0 5-1 6-3l2 3v1a4 4 0 0 1-8 0zM4 21v-2a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v2"/></>}
    </svg>}
  </span>;
}

export function SelectedSummary({ patient, onClear, clearTestId = "selected-patient-clear", allowProfile = false, lookup }: { patient: Patient; onClear: () => void; clearTestId?: string; allowProfile?: boolean; lookup?: {mode:PatientSearchMode;value:string} | null }) {
  const profilePath = allowProfile && patient.person_id ? `/api/v1/patients/${patient.patient_profile_id}` : null;
  const profile = useApiQuery<Patient>(profilePath, "خواندن اطلاعات بیمار ناموفق بود");
  const coverage = useApiQuery<{coverage_status:string;insurer_name:string|null}>(profilePath ? profilePath + "/insurance" : null, "خواندن بیمه ناموفق بود");
  const details = profile.data?.patient_profile_id === patient.patient_profile_id && !profile.error ? profile.data : patient;
  const phoneDisplay = lookup?.mode === "phone" ? lookup.value : details.masked_phone;
  const coverageLabel = !coverage.error && coverage.data ? coverage.data.coverage_status === "UNINSURED" ? "بدون بیمه" : coverage.data.insurer_name ?? "نامشخص" : null;
  return (
    <div className="desk-patient-summary ds-card" data-testid="selected-patient">
      <div className="desk-patient-person"><PatientAvatar gender={details.gender} />
      <div className="desk-patient-identity">
        <p className="desk-patient-name" data-testid="summary-patient">{patient.first_name} {patient.last_name}</p>
        <div className="desk-patient-facts">
          {lookup?.mode === "national" ? <span className="desk-patient-fact"><Icon name="user" size="sm"/><b dir="ltr">{lookup.value}</b></span> : null}
          {details.dossier_number ? <span className="desk-patient-fact"><Icon name="catalog" size="sm"/> پرونده: <b dir="ltr">{details.dossier_number}</b></span> : null}
          {phoneDisplay ? <span className="desk-patient-fact"><Icon name="phone" size="sm" /><b dir="ltr">{phoneDisplay}</b></span> : null}
          {details.birth_date ? <span className="desk-patient-fact" data-testid="summary-patient-birth-date">تولد: <b dir="ltr">{birthDateLabel(details.birth_date)}</b></span> : null}
          {coverageLabel ? <span className="desk-patient-fact"><Icon name="access" size="sm" />{coverageLabel}</span> : null}
          {details.masked_identifier && lookup?.mode !== "national" ? <span className="desk-patient-fact"><Icon name="user" size="sm"/><b dir="ltr">{details.masked_identifier}</b></span> : null}
        </div>
      </div>
      </div>
      <div className="desk-patient-actions">
        {allowProfile && patient.person_id ? <Link href={`/patients/${patient.patient_profile_id}`} className="ds-btn ds-btn-ghost" data-testid="selected-patient-profile"><Icon name="catalog" size="sm" /> پرونده بیمار</Link> : null}
        <Button variant="ghost" icon="transfer" onClick={onClear} data-testid={clearTestId}>تغییر بیمار</Button>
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
  const idInvalid = searchMode === "national" && digitCounterState("national_id", query).invalid;
  const phoneTarget = term.startsWith("+98") ? 13 : term.startsWith("9") ? 10 : 11;
  const phoneRemaining = Math.max(0, phoneTarget - term.length);
  const phoneInvalid = searchMode === "phone" && term.length >= phoneTarget && !searchReady;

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
      <div className="desk-identification-fields">
        <div className="space-y-1">
          <SegmentedControl label="روش جستجو" value={searchMode} options={SEARCH_MODES} disabled={disabled}
            onChange={value => { setActiveIndex(0); onSearchModeChange(value); }}
            testId="desk-search-mode" />
        </div>
        {searchMode !== "other" ? <div className="flex items-end gap-2 desk-search-row">
          <div className="min-w-0 flex-1 desk-search-input-wrap">
            {searchMode === "national" ? <DigitCounterInput kind="national_id" className="desk-national-input" dir="ltr" inputRef={inputRef} disabled={disabled} data-testid="patient-search-query" aria-label="کد ملی" placeholder="کد ملی 10 رقمی" value={query} onValueChange={onQueryChange} onKeyDown={onKeyDown} /> : <SearchField
              aria-label={searchMode === "phone" ? "شماره تلفن" : "نام بیمار"}
              inputMode={searchMode === "phone" ? "tel" : "text"}
              dir={searchMode === "name" ? "rtl" : "ltr"}
              inputRef={inputRef}
              disabled={disabled}
              data-testid="patient-search-query"
              role="combobox"
              aria-expanded={patients.length > 0}
              aria-controls={listId}
              aria-autocomplete={searchMode === "name" ? "list" : "none"}
              aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
              placeholder={searchMode === "phone" ? "شماره کامل تلفن" : "نام یا نام خانوادگی"}
              maxLength={searchMode === "phone" ? 13 : 120}
              value={query}
              busy={searching}
              onValueChange={(value) => {
                setActiveIndex(0);
                onQueryChange(value);
              }}
              onKeyDown={onKeyDown}
            />}
          {searchMode === "phone" ? <span data-testid="desk-phone-counter" className={`desk-phone-counter ${searchReady ? "is-valid" : phoneInvalid ? "is-invalid" : ""}`} aria-label={searchReady ? "شماره معتبر" : phoneInvalid ? "شماره نامعتبر" : `${phoneRemaining} رقم باقی مانده`}>{searchReady ? <Icon name="check" size="sm" /> : phoneInvalid ? <Icon name="close" size="sm" /> : phoneRemaining}</span> : null}
          </div>
          <Button variant="primary" data-testid="patient-search-submit" disabled={disabled || !searchReady || searching} onClick={onSearch}>
            جستجو
          </Button>
        </div> : null}

      </div>

      <div aria-live="polite" className="sr-only">
        {searched ? `${patients.length} نتیجه` : ""}
      </div>

      {searching ? (
        <p className="text-sm text-[var(--ds-text-muted)]" data-testid="patient-search-loading">در حال جستجو…</p>
      ) : null}
      {idInvalid || phoneInvalid ? <p className="ds-field-error" role="alert" data-testid="patient-search-incomplete">{idInvalid ? "کد ملی نامعتبر است." : "شماره تلفن نامعتبر است."}</p> : term.length > 0 && !searchReady ? (
        <p className="ds-field-error" data-testid="patient-search-incomplete">{searchMode === "name" ? `حداقل ${PATIENT_SEARCH_MIN} حرف` : searchMode === "national" ? "کد ملی معتبر 10 رقمی وارد کنید." : "شماره تلفن کامل وارد کنید."}</p>
      ) : null}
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
