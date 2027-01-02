"use client";
import {patientName} from "@/lib/format/patient-name";

import { useState, type FormEvent } from "react";
import { JalaliDateField } from "@/components/forms/jalali/JalaliDateField";
import { SegmentedControl } from "@/components/forms/SegmentedControl";
import { TextField } from "@/components/forms/TextField";
import { Button } from "@/components/ui/Button";
import type { IdentityType } from "@/features/patients/PatientRegisterForm";
import { isValidNationalIdChecksum, normalizeNationalIdInput } from "@/lib/national-id";
import { isDeskSearchReady, type PatientSearchMode } from "./useDeskPatients";
import { DigitCounterInput, digitCounterState } from "@/components/forms/DigitCounterInput";
import { tehranTodayYmd } from "@/lib/tehran";
import { SelectMenu } from "@/components/forms/SelectMenu";

const IDENTITY_OPTIONS = [
  { value: "IR_NATIONAL_ID" as const, label: "کد ملی", testId: "desk-identity-national" },
  { value: "FOREIGN_FIDA_CODE" as const, label: "فیدا", testId: "desk-identity-fida" },
  { value: "FOREIGN_PASSPORT" as const, label: "گذرنامه", testId: "desk-identity-passport" },
  { value: "EXCEPTION" as const, label: "بدون شناسه", testId: "desk-identity-exception" },
];

type Props = {
  searchMode: PatientSearchMode;
  identityPrefilled: boolean;
  phonePrefilled: boolean;
  firstName: string;
  lastName: string;
  birthDate: string;
  nationalId: string;
  phone: string;
  identityType: IdentityType;
  identityExceptionReason: string;
  onFirstNameChange: (value: string) => void;
  onLastNameChange: (value: string) => void;
  onBirthDateChange: (value: string) => void;
  onNationalIdChange: (value: string) => void;
  onPhoneChange: (value: string) => void;
  onIdentityTypeChange: (value: IdentityType) => void;
  onIdentityExceptionReasonChange: (value: string) => void;
  registering: boolean;
  onRegister: (event: FormEvent) => void;
  gender: "" | "MALE" | "FEMALE";
  onGenderChange: (value: "" | "MALE" | "FEMALE") => void;
  initialCoverage: string;
  onInitialCoverageChange: (value: string) => void;
  insurers: { id: string; insurer_name: string }[];
  insuranceUnavailable?: boolean;
  onRetryInsurance?: () => void;
};

export function PatientQuickRegister({
  searchMode,
  identityPrefilled,
  phonePrefilled,
  firstName,
  lastName,
  birthDate,
  nationalId,
  phone,
  identityType,
  identityExceptionReason,
  onFirstNameChange,
  onLastNameChange,
  onBirthDateChange,
  onNationalIdChange,
  onPhoneChange,
  onIdentityTypeChange,
  onIdentityExceptionReasonChange,
  registering,
  onRegister,
  gender,
  onGenderChange,
  initialCoverage,
  onInitialCoverageChange,
  insurers,
  insuranceUnavailable = false,
  onRetryInsurance,
}: Props) {
  const [birthValid,setBirthValid] = useState(true);
  const [birthExpanded, setBirthExpanded] = useState(Boolean(birthDate));
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const touch = (name: string) => () => setTouched(previous => ({...previous, [name]:true}));
  const missing = (name: string, value: string, message: string) => touched[name] && !value.trim() ? message : undefined;
  const digits = normalizeNationalIdInput(nationalId);
  const needsId = identityType !== "EXCEPTION";
  const idOk =
    !needsId ||
    (identityType === "IR_NATIONAL_ID"
      ? digits.length === 10 && isValidNationalIdChecksum(digits)
      : digitCounterState(identityType === "FOREIGN_FIDA_CODE" ? "fida" : "passport", nationalId).valid);
  const ready = birthValid && firstName.trim().length > 0 && lastName.trim().length > 0 && idOk && !!gender && isDeskSearchReady("phone",phone) && (identityType !== "EXCEPTION" || !!identityExceptionReason.trim());
  const submitDisabledTitle = registering
    ? undefined
    : !birthValid ? "تاریخ تولد معتبر نیست"
    : !firstName.trim() || !lastName.trim()
      ? "نام و نام خانوادگی الزامی است"
      : !idOk
        ? identityType === "IR_NATIONAL_ID"
          ? "کد ملی معتبر 10 رقمی وارد کنید"
          : "شناسه خارجی را کامل وارد کنید"
        : !gender ? "جنسیت را انتخاب کنید" : !isDeskSearchReady("phone",phone) ? "شماره تماس معتبر وارد کنید" : identityType==="EXCEPTION" && !identityExceptionReason.trim() ? "دلیل ثبت بدون شناسه را وارد کنید" : undefined;

  return (
    <form onSubmit={event=>{if(!ready || registering) {event.preventDefault();return;}onRegister(event);}} className="desk-registration-form space-y-4 border-t border-[var(--ds-border)] pt-4" aria-label="ثبت بیمار جدید">
      <h3 className="ds-section-title">اطلاعات بیمار جدید</h3>
      <div className="desk-registration-grid">
        <TextField requiredMark label="نام" data-testid="patient-first-name" value={firstName} onChange={e => onFirstNameChange(patientName(e.target.value))} required disabled={registering} maxLength={100} autoComplete="off" placeholder="نام" onBlur={touch("first")} error={missing("first",firstName,"نام الزامی است.")} />
        <TextField requiredMark label="نام خانوادگی" data-testid="patient-last-name" value={lastName} onChange={e => onLastNameChange(patientName(e.target.value))} required disabled={registering} maxLength={100} autoComplete="off" placeholder="نام خانوادگی" onBlur={touch("last")} error={missing("last",lastName,"نام خانوادگی الزامی است.")} />
        {phonePrefilled ? <DigitCounterInput validateOnBlur kind="national_id" label="کد ملی" dir="ltr" className="desk-national-input" value={nationalId} onValueChange={onNationalIdChange} required disabled={registering} data-testid="patient-national-id"/> : <DigitCounterInput kind="phone" localPhone validateOnBlur label="تلفن" required data-testid="patient-phone" value={phone} onValueChange={onPhoneChange} dir="ltr" className="desk-national-input" disabled={registering} placeholder="شماره تماس 11 رقمی" />}
        <div className="space-y-1" onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget)) touch("gender")();}}>
          <span className="ds-field-label">جنسیت <span className="desk-required" aria-hidden="true">*</span></span>
          <SegmentedControl animated required invalid={!!missing("gender",gender,"جنسیت الزامی است.")} label="جنسیت" value={gender} onChange={onGenderChange} disabled={registering} testId="desk-gender" options={[
            {value:"MALE",label:"مرد",testId:"desk-gender-male"},
            {value:"FEMALE",label:"زن",testId:"desk-gender-female"},
          ]} />
          {missing("gender",gender,"جنسیت الزامی است.") ? <p className="ds-field-error" role="alert">جنسیت الزامی است.</p> : null}
        </div>
        <div><SelectMenu label="نوع بیمه (اختیاری)" value={initialCoverage} onChange={onInitialCoverageChange} disabled={registering || insuranceUnavailable} searchable testId="desk-registration-insurance" options={[
          {value:"",label:"نامشخص"},
          {value:"UNINSURED",label:"بدون بیمه / آزاد"},
          ...insurers.map(item => ({value:item.id,label:item.insurer_name})),
        ]} />{insuranceUnavailable ? <p className="ds-hint">فهرست بیمه در دسترس نیست. <button type="button" onClick={onRetryInsurance} disabled={registering} className="underline">تلاش مجدد</button></p> : null}</div>
        <div className="desk-birth-slot">
          {birthExpanded || birthDate ? <JalaliDateField label="تاریخ تولد (اختیاری)" value={birthDate} onChange={onBirthDateChange} max={tehranTodayYmd()} disabled={registering} testId="patient-birth-date" compact allowClear enhancedCalendar onValidityChange={setBirthValid} /> : <><span className="ds-field-label" aria-hidden="true">اطلاعات تکمیلی</span><Button variant="ghost" icon="plus" className="desk-add-birth" disabled={registering} onClick={()=>setBirthExpanded(true)} data-testid="desk-add-birth">تاریخ تولد</Button></>}
        </div>
      </div>
      {!identityPrefilled && !phonePrefilled ? <div className="desk-registration-identity">
        {searchMode === "other" ? <div className="space-y-1">
          <span className="ds-field-label">نوع شناسه <span className="desk-required" aria-hidden="true">*</span></span>
          <SegmentedControl animated required label="نوع شناسه" value={identityType} options={IDENTITY_OPTIONS.filter(option=>option.value!=="IR_NATIONAL_ID")}
            onChange={value=>{onIdentityTypeChange(value);onNationalIdChange("");onIdentityExceptionReasonChange("");setTouched(previous=>({...previous,reason:false,foreign:false}));}} disabled={registering} testId="desk-identity-type" />
        </div> : null}
        {identityType === "EXCEPTION" ? (
          <TextField requiredMark label="دلیل ثبت بدون شناسه" required data-testid="patient-identity-exception"
            value={identityExceptionReason} onChange={e => onIdentityExceptionReasonChange(e.target.value)}
            maxLength={200} autoComplete="off" disabled={registering} onBlur={touch("reason")} error={missing("reason",identityExceptionReason,"دلیل ثبت بدون شناسه الزامی است.")} />
        ) : identityType === "IR_NATIONAL_ID" ? <DigitCounterInput validateOnBlur kind="national_id" label="کد ملی" dir="ltr" className="desk-national-input" value={nationalId} onValueChange={onNationalIdChange} required disabled={registering} data-testid="patient-national-id"/> : (
          <DigitCounterInput key={identityType} kind={identityType === "FOREIGN_FIDA_CODE" ? "fida" : "passport"} validateOnBlur required
            label={identityType === "FOREIGN_FIDA_CODE" ? "کد فیدا" : "شماره گذرنامه"}
            data-testid="patient-national-id" value={nationalId} onValueChange={onNationalIdChange}
            dir="ltr" className="desk-national-input" disabled={registering}
            placeholder={identityType === "FOREIGN_FIDA_CODE" ? "کد فیدا 12 رقمی" : "شماره گذرنامه"} />
        )}
      </div> : null}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" icon="plus" loading={registering} disabled={!ready || registering}
          title={submitDisabledTitle} data-testid="patient-register-submit">ثبت و ادامه</Button>
      </div>
    </form>
  );
}
