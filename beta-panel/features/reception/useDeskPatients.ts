"use client";
import {patientName} from "@/lib/format/patient-name";

import { FormEvent, useEffect, useRef, useLayoutEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { apiFetch, formatApiError, type ApiErrorBody } from "@/lib/client";
import { apiJson, buildQuery } from "@/lib/api";
import { useSession } from "@/components/session/SessionProvider";
import type { IdentityType } from "@/features/patients/PatientRegisterForm";
import { isValidNationalIdChecksum, normalizeNationalIdInput } from "@/lib/national-id";
import { parseUuidQueryParam } from "@/lib/deep-links";
import { normalizeInputDigits } from "@/lib/format/digits";
import { normalizeDeskPhoneInput, isValidDeskPhone } from "@/lib/phone";
import type { DeskFeedback } from "./useDeskFeedback";
import type { Patient } from "./types";

const SEARCH_DEBOUNCE_MS = 300;
export const PATIENT_SEARCH_MIN = 2;

export type PatientSearchMode = "national" | "phone" | "name" | "other";
type SearchState = { q: string; items: Patient[]; failed?: boolean } | null;

export function isDeskSearchReady(mode: PatientSearchMode, query: string): boolean {
  const term = normalizeInputDigits(query.trim());
  if (mode === "other") return false;
  if (mode === "national") return /^\d{10}$/.test(term) && isValidNationalIdChecksum(term);
  if (mode === "phone") return isValidDeskPhone(term);
  return term.length >= PATIENT_SEARCH_MIN;
}

type IdentifierLookup = {
  found: boolean;
  patient_profile_id?: string | null;
  person_id?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  masked_display?: string | null;
  is_active?: boolean | null;
  birth_date?: string | null;
  gender?: string | null;
};

/** Patient search (debounced, cancellable), quick registration and `?patient=<id>` deep-link selection. */
export function useDeskPatients(feedback: DeskFeedback, onSelectionChange: () => void, departmentId: string) {
  const router = useRouter();
  const { status } = useSession();
  const requestedPatientId = parseUuidQueryParam(useSearchParams().get("patient"));
  const { setError, setMessage } = feedback;
  const [query, setQuery] = useState("");
  const [selectedLookup, setSelectedLookup] = useState<{mode: PatientSearchMode; value: string} | null>(null);
  const [searchMode, setSearchModeState] = useState<PatientSearchMode>("national");
  const [retry, setRetry] = useState(0);
  const [lookupNeedsScope, setLookupNeedsScope] = useState(false);
  const selectionChanged = useRef(onSelectionChange);
  useLayoutEffect(() => { selectionChanged.current = onSelectionChange; }, [onSelectionChange]);
  const [searchState, setSearchState] = useState<SearchState>(null);
  const [selectedPatient, setSelectedPatient] = useState<Patient | null>(null);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [birthDate, setBirthDate] = useState("");
  const [gender, setGender] = useState<"" | "MALE" | "FEMALE">("");
  const [initialCoverage, setInitialCoverage] = useState("");
  const [nationalId, setNationalId] = useState("");
  const [phone, setPhone] = useState("");
  const [identityType, setIdentityType] = useState<IdentityType>("IR_NATIONAL_ID");
  const [identityExceptionReason, setIdentityExceptionReason] = useState("");
  const [registering, setRegistering] = useState(false);

  const term = query.trim();
  const searchKey = JSON.stringify([searchMode, departmentId, term, retry]);
  const searchable = isDeskSearchReady(searchMode, term);
  const patients = searchState?.q === searchKey ? searchState.items : [];
  const searching = status === "ready" && searchable && searchState?.q !== searchKey;

  useEffect(() => {
    if (status !== "ready" || !searchable) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const options = { signal: controller.signal };
      try {
        let items: Patient[];
        if (searchMode === "national") {
          const result = await apiJson<IdentifierLookup>("/api/patients/lookup/identifier", {
            ...options, method: "POST",
            body: { id_type: "IR_NATIONAL_ID", value: term, department_id: departmentId || undefined },
            fallbackMessage: "جستجوی کد ملی ناموفق بود",
          });
          if (controller.signal.aborted) return;
          if (!result.ok) {
            if (result.aborted) return;
            if (result.status === 403) setLookupNeedsScope(true);
            setError(result.message);
            setSearchState({ q: searchKey, items: [], failed: true });
            return;
          }
          if (result.data.found) {
            if (!result.data.patient_profile_id || result.data.is_active !== true) {
              setError("شناسه موجود است، اما پرونده فعال قابل پذیرش نیست.");
              setSearchState({ q: searchKey, items: [], failed: true });
              return;
            }
            const patient: Patient = {
              patient_profile_id: result.data.patient_profile_id,
              person_id: result.data.person_id ?? null,
              first_name: result.data.first_name ?? "",
              last_name: result.data.last_name ?? "",
              birth_date: result.data.birth_date ?? null,
              gender: result.data.gender ?? null,
              is_active: true,
            };
            // A verified, unique national ID never needs a second selection click.
            setError(null);
            setSelectedLookup({mode: searchMode, value: term});
            setQuery("");
            setSearchState(null);
            setSelectedPatient(patient);
            selectionChanged.current();
            return;
          }
          items = [];
        } else {
          const result = await (searchMode === "phone"
            ? apiJson<{ items?: Patient[] }>("/api/patients/lookup/phone", {
                ...options, method: "POST", body: { phone: term, limit: 20, department_id: departmentId || undefined },
                fallbackMessage: "جستجوی شماره تماس ناموفق بود",
              })
            : apiJson<{ items?: Patient[] }>(`/api/patients${buildQuery({ q: term, limit: 20 })}`, {
                ...options, fallbackMessage: "جستجوی بیمار ناموفق بود",
              }));
          if (controller.signal.aborted) return;
          if (!result.ok) {
            if (result.aborted) return;
            if (result.status === 403 && searchMode === "phone") setLookupNeedsScope(true);
            setError(result.message);
            setSearchState({ q: searchKey, items: [], failed: true });
            return;
          }
          items = result.data.items ?? [];
        }
        setError(null);
        setSearchState({ q: searchKey, items });
      } catch {
        if (controller.signal.aborted) return;
        setError("ارتباط برای جستجوی بیمار برقرار نشد");
        setSearchState({ q: searchKey, items: [], failed: true });
      }
    }, searchMode === "name" ? SEARCH_DEBOUNCE_MS : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [term, status, setError, searchable, searchMode, departmentId, searchKey]);

  useEffect(() => {
    if (status !== "ready" || !requestedPatientId) return;
    let cancelled = false;
    async function loadRequested() {
      try {
        const response = await apiFetch(`/api/v1/patients/${encodeURIComponent(requestedPatientId as string)}`);
        if (cancelled) return;
        if (!response.ok) {
          setError("بیمار انتخاب‌شده یافت نشد یا دسترسی به آن مجاز نیست");
          return;
        }
        const data = (await response.json()) as Patient & { is_active?: boolean };
        if (cancelled) return;
        if (data.is_active === false) {
          setError("این بیمار غیرفعال است و نوبت‌دهی برای او ممکن نیست");
          return;
        }
        setSelectedLookup(null);
        setSelectedPatient(data);
        onSelectionChange();
      } catch {
        if (!cancelled) setError("ارتباط برای بارگذاری بیمار برقرار نشد");
      }
    }
    void loadRequested();
    return () => {
      cancelled = true;
    };
    // onSelectionChange is intentionally excluded: the deep link must load once per id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedPatientId, status, setError]);

  function selectPatient(patient: Patient, fromSearch = true) {
    setSelectedLookup(fromSearch && query.trim() ? {mode:searchMode,value:query.trim()} : null);
    setQuery("");
    setSearchState(null);
    setSelectedPatient(patient);
    onSelectionChange();
  }

  function stripPatientQueryParam() {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has("patient")) return;
    url.searchParams.delete("patient");
    const qs = url.searchParams.toString();
    router.replace(qs ? `${url.pathname}?${qs}` : url.pathname);
  }

  function clearSelection() {
    setSelectedPatient(null);
    setSelectedLookup(null);
    setQuery("");
    setSearchModeState("national");
    setLookupNeedsScope(false);
    setSearchState(null);
    setFirstName("");
    setLastName("");
    setBirthDate("");
    setGender("");
    setInitialCoverage("");
    setNationalId("");
    setPhone("");
    setIdentityType("IR_NATIONAL_ID");
    setIdentityExceptionReason("");
    onSelectionChange();
    stripPatientQueryParam();
  }

  function searchPatients() {
    if (!searchable || searching) return;
    setError(null);
    setRetry(value => value + 1);
  }

  function changeSearchMode(value: PatientSearchMode) {
    if (value === searchMode) return;
    setQuery("");
    setSearchState(null);
    setError(null);
    setLookupNeedsScope(false);
    setSearchModeState(value);
  }

  function changeSearchQuery(value: string) {
    const normalized = searchMode === "national" ? normalizeNationalIdInput(value) : searchMode === "phone" ? normalizeDeskPhoneInput(value) : patientName(value).slice(0,120);
    if (normalized === query) return;
    setQuery(normalized);
    setSearchState(null);
    setError(null);
  }

  async function registerPatient(event: FormEvent) {
    event.preventDefault();
    if (registering) return;
    if (!firstName.trim() || !lastName.trim() || !gender || !isDeskSearchReady("phone", phone) || (identityType === "EXCEPTION" && !identityExceptionReason.trim())) {
      setError("نام، نام خانوادگی، جنسیت، شماره تماس معتبر و دلیل ثبت بدون شناسه (در صورت نیاز) الزامی است.");
      return;
    }
    setError(null);
    setMessage(null);
    setRegistering(true);
    try {
      const response = await apiFetch("/api/patients", {
        method: "POST",
        csrf: true,
        body: JSON.stringify({
          first_name: firstName.trim(),
          last_name: lastName.trim(),
          birth_date: birthDate || null,
          gender: gender || null,
          coverage_status: initialCoverage ? (initialCoverage === "UNINSURED" ? "UNINSURED" : "RECORDED") : null,
          insurer_id: initialCoverage && initialCoverage !== "UNINSURED" ? initialCoverage : null,
          identity_type: identityType,
          national_id: identityType === "EXCEPTION" ? null : nationalId.trim() || null,
          phone: normalizeDeskPhoneInput(phone) || null,
          identity_exception_reason: identityType === "EXCEPTION" ? identityExceptionReason.trim() || null : null,
        }),
      });
      if (response.status === 401) {
        router.replace("/login?expired=1");
        return;
      }
      const data = (await response.json().catch(() => ({}))) as ApiErrorBody & Patient;
      if (!response.ok) {
        setError(formatApiError(data, "ثبت بیمار ناموفق بود"));
        return;
      }
      setSelectedLookup(identityType === "IR_NATIONAL_ID" && nationalId ? {mode:"national",value:nationalId} : null);
      setQuery("");
      setSearchState(null);
      setSelectedPatient(data);
      onSelectionChange();
      setMessage(`بیمار ثبت شد: ${data.first_name} ${data.last_name}`);
      setFirstName("");
      setLastName("");
      setBirthDate("");
      setGender("");
      setInitialCoverage("");
      setNationalId("");
      setPhone("");
      setIdentityType("IR_NATIONAL_ID");
      setIdentityExceptionReason("");
    } catch {
      setError("ارتباط برای ثبت بیمار برقرار نشد — نتیجه نامشخص است؛ پیش از ثبت دوباره، جستجو کنید");
    } finally {
      setRegistering(false);
    }
  }

  return {
    query,
    selectedLookup,
    setQuery: changeSearchQuery,
    searchMode,
    setSearchMode: changeSearchMode,
    searchReady: searchable,
    lookupNeedsScope,
    gender,
    setGender,
    initialCoverage,
    setInitialCoverage,
    patients,
    searching,
    searched: searchState?.q === searchKey && !searchState.failed && searchable,
    selectedPatient,
    updateSelectedPatient(saved: Patient) {
      // A profile edit is not a new selection. Keep drafts and ignore late responses for another patient.
      setSelectedPatient(current => current?.patient_profile_id === saved.patient_profile_id
        ? { ...current, first_name: saved.first_name, last_name: saved.last_name,
            gender:saved.gender, birth_date: saved.birth_date, dossier_number: saved.dossier_number }
        : current);
    },
    selectPatient,
    clearSelection,
    firstName,
    setFirstName,
    lastName,
    setLastName,
    birthDate,
    setBirthDate,
    nationalId,
    setNationalId,
    phone,
    setPhone: (value: string) => setPhone(normalizeDeskPhoneInput(value)),
    identityType,
    setIdentityType,
    identityExceptionReason,
    setIdentityExceptionReason,
    registering,
    searchPatients,
    registerPatient,
  };
}
