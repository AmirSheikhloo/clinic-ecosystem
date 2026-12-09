"use client";

import Link from "next/link";
import { useId, useState, type KeyboardEvent, type RefObject } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { useApiQuery } from "@/lib/use-api-query";
import { SearchField } from "@/components/forms/SearchField";
import { formatJalaliFromTehranYmd } from "@/lib/format/jalali";
import { SegmentedControl } from "@/components/forms/SegmentedControl";
import { PATIENT_SEARCH_MIN, type PatientSearchMode } from "./useDeskPatients";
const SEARCH_MODES = [
  { value: "national", label: "کد ملی", testId: "desk-search-national" },
  { value: "phone", label: "تلفن", testId: "desk-search-phone" },
  { value: "name", label: "نام", testId: "desk-search-name" },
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
  return birthDate ? formatJalaliFromTehranYmd(birthDate) : "ثبت نشده";
}

function PatientAvatar({ gender }: { gender?: string | null }) {
  const kind = gender?.toUpperCase() === "MALE" ? "male" : gender?.toUpperCase() === "FEMALE" ? "female" : "unknown";
  return <span className="desk-patient-avatar" aria-hidden="true" data-testid="desk-patient-avatar" data-gender={kind}>
    {kind === "unknown" ? <Icon name="user" /> : <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      {kind === "male" ? <><path d="M8 10V7a4 4 0 0 1 8 0v3"/><path d="M8 9c2 0 4-1 5-3l3 2"/><path d="M8 10a4 4 0 0 0 8 0M4 21v-2a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v2"/></> : <><path d="M6.5 13V8a5.5 5.5 0 0 1 11 0v5l2 2h-4M8.5 15H4.5l2-2M8 9c3 0 5-1 6-3l2 3v1a4 4 0 0 1-8 0zM4 21v-2a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v2"/></>}
    </svg>}
  </span>;
}

export function SelectedSummary({ patient, onClear, clearTestId = "selected-patient-clear", allowProfile = false }: { patient: Patient; onClear: () => void; clearTestId?: string; allowProfile?: boolean }) {
  const profilePath = allowProfile && patient.person_id ? `/api/v1/patients/${patient.patient_profile_id}` : null;
  const profile = useApiQuery<Patient>(profilePath, "خواندن اطلاعات بیمار ناموفق بود");
  const coverage = useApiQuery<{coverage_status:string;insurer_name:string|null}>(profilePath ? profilePath + "/insurance" : null, "خواندن بیمه ناموفق بود");
  const details = profile.data?.patient_profile_id === patient.patient_profile_id && !profile.error ? profile.data : patient;
  const coverageLabel = !coverage.error && coverage.data ? coverage.data.coverage_status === "UNINSURED" ? "بدون بیمه" : coverage.data.insurer_name ?? "نامشخص" : null;
  return (
    <div className="desk-patient-summary rounded-[var(--ds-radius-lg)] border border-[var(--ds-border)] bg-[var(--ds-surface)] p-4" data-testid="selected-patient">
      <div className="flex flex-wrap items-center gap-3">
        <PatientAvatar gender={details.gender} />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 font-semibold text-[var(--ds-heading)]">
            <span className="truncate">{patient.first_name} {patient.last_name}</span>
            <Icon name="success" size="sm" />
          </p>
          <span className="text-xs text-[var(--ds-text-muted)]">بیمار شناسایی شد</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {allowProfile && patient.person_id ? <Link href={`/patients/${patient.patient_profile_id}`} className="ds-btn ds-btn-ghost" data-testid="selected-patient-profile">پرونده بیمار</Link> : null}
          <Button variant="subtle" icon="close" onClick={onClear} data-testid={clearTestId}>تغییر بیمار</Button>
        </div>
      </div>
      {details.masked_phone || details.dossier_number || details.birth_date || coverageLabel ? <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--ds-border)] pt-3 text-xs">
        {details.masked_phone ? <span className="desk-patient-fact">تلفن <b dir="ltr">{details.masked_phone}</b></span> : null}
        {details.dossier_number ? <span className="desk-patient-fact">پرونده <b dir="ltr">{details.dossier_number}</b></span> : null}
        {coverageLabel ? <span className="desk-patient-fact">بیمه: <b>{coverageLabel}</b></span> : null}
        {details.birth_date ? <span className="desk-patient-fact">تولد: <b dir="ltr">{birthDateLabel(details.birth_date)}</b></span> : null}
      </div> : null}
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
      if (active >= 0 && patients[active].is_active !== false) onSelect(patients[active]);
      else onSearch();
    }
  }

  if (selectedPatient) return <SelectedSummary key={selectedPatient.patient_profile_id} patient={selectedPatient} onClear={onClear} allowProfile={allowProfile} />;
  return (
    <div className="space-y-3">
      <div className="grid items-end gap-3 lg:grid-cols-[minmax(16rem,1fr)_minmax(0,2fr)]">
        <div className="space-y-1">
          <span className="ds-field-label">روش شناسایی</span>
          <SegmentedControl label="روش جستجو" value={searchMode} options={SEARCH_MODES} disabled={disabled}
            onChange={value => { setActiveIndex(0); onSearchModeChange(value); }}
            testId="desk-search-mode" />
        </div>
        <div className="flex items-end gap-2 desk-search-row">
          <div className="min-w-0 flex-1">
            <SearchField
              label={searchMode === "national" ? "کد ملی" : searchMode === "phone" ? "شماره تلفن" : "نام بیمار"}
              inputMode={searchMode === "national" ? "numeric" : searchMode === "phone" ? "tel" : "text"}
              dir={searchMode === "name" ? "rtl" : "ltr"}
              inputRef={inputRef}
              disabled={disabled}
              data-testid="patient-search-query"
              role="combobox"
              aria-expanded={patients.length > 0}
              aria-controls={listId}
              aria-autocomplete={searchMode === "name" ? "list" : "none"}
              aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
              placeholder={searchMode === "national" ? "کد ملی 10 رقمی" : searchMode === "phone" ? "شماره کامل تلفن" : "نام یا نام خانوادگی"}
              value={query}
              busy={searching}
              onValueChange={(value) => {
                setActiveIndex(0);
                onQueryChange(value);
              }}
              onKeyDown={onKeyDown}
            />
          </div>
          <Button variant="primary" data-testid="patient-search-submit" disabled={disabled || !searchReady || searching} onClick={onSearch}>
            جستجو
          </Button>
        </div>

      </div>

      <div aria-live="polite" className="sr-only">
        {searched ? `${patients.length} نتیجه` : ""}
      </div>

      {searching ? (
        <p className="text-sm text-[var(--ds-text-muted)]" data-testid="patient-search-loading">در حال جستجو…</p>
      ) : null}
      {term.length > 0 && !searchReady ? (
        <p className="text-sm text-[var(--ds-text-muted)]" data-testid="patient-search-incomplete">{searchMode === "name" ? `حداقل ${PATIENT_SEARCH_MIN} حرف` : searchMode === "national" ? "کد ملی معتبر 10 رقمی وارد کنید." : "شماره تلفن کامل وارد کنید."}</p>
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
