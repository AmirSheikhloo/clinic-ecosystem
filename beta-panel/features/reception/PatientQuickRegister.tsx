"use client";

import type { FormEvent } from "react";
import { JalaliDateField } from "@/components/forms/jalali/JalaliDateField";
import { SegmentedControl } from "@/components/forms/SegmentedControl";
import { TextField } from "@/components/forms/TextField";
import { Button } from "@/components/ui/Button";
import type { IdentityType } from "@/features/patients/PatientRegisterForm";
import { isValidNationalIdChecksum, normalizeNationalIdInput } from "@/lib/national-id";
import { normalizePhoneInput } from "@/lib/phone";
import { tehranTodayYmd } from "@/lib/tehran";
import { SelectMenu } from "@/components/forms/SelectMenu";

const IDENTITY_OPTIONS = [
  { value: "IR_NATIONAL_ID" as const, label: "کد ملی", testId: "desk-identity-national" },
  { value: "FOREIGN_FIDA_CODE" as const, label: "فیدا", testId: "desk-identity-fida" },
  { value: "FOREIGN_PASSPORT" as const, label: "گذرنامه", testId: "desk-identity-passport" },
  { value: "EXCEPTION" as const, label: "بدون شناسه", testId: "desk-identity-exception" },
];

type Props = {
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
  const digits = normalizeNationalIdInput(nationalId);
  const needsId = identityType !== "EXCEPTION";
  const idOk =
    !needsId ||
    (identityType === "IR_NATIONAL_ID"
      ? digits.length === 10 && isValidNationalIdChecksum(digits)
      : nationalId.trim().length >= 3);
  const ready = firstName.trim().length > 0 && lastName.trim().length > 0 && idOk;
  const submitDisabledTitle = registering
    ? undefined
    : !firstName.trim() || !lastName.trim()
      ? "نام و نام خانوادگی الزامی است"
      : !idOk
        ? identityType === "IR_NATIONAL_ID"
          ? "کد ملی معتبر 10 رقمی وارد کنید"
          : "شناسه خارجی را کامل وارد کنید"
        : undefined;

  return (
    <form onSubmit={onRegister} className="space-y-4 border-t border-[var(--ds-border)] pt-4" aria-label="ثبت بیمار جدید">
      <h3 className="ds-section-title">اطلاعات بیمار جدید</h3>
      <div className="grid items-start gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <TextField label="نام" data-testid="patient-first-name" value={firstName} onChange={e => onFirstNameChange(e.target.value)} required disabled={registering} maxLength={100} autoComplete="off" placeholder="نام" />
        <TextField label="نام خانوادگی" data-testid="patient-last-name" value={lastName} onChange={e => onLastNameChange(e.target.value)} required disabled={registering} maxLength={100} autoComplete="off" placeholder="نام خانوادگی" />
        <TextField label="تلفن (اختیاری)" data-testid="patient-phone" value={phone} onChange={e => onPhoneChange(normalizePhoneInput(e.target.value))} inputMode="tel" dir="ltr" disabled={registering} maxLength={20} autoComplete="off" placeholder="شماره تماس" />
        <div className="space-y-1">
          <span className="ds-field-label">جنسیت</span>
          <SegmentedControl label="جنسیت" value={gender} onChange={onGenderChange} disabled={registering} testId="desk-gender" options={[
            {value:"MALE",label:"مرد",testId:"desk-gender-male"},
            {value:"FEMALE",label:"زن",testId:"desk-gender-female"},
            {value:"",label:"نامشخص",testId:"desk-gender-unknown"},
          ]} />
        </div>
        <JalaliDateField label="تاریخ تولد (اختیاری)" value={birthDate} onChange={onBirthDateChange} max={tehranTodayYmd()} disabled={registering} testId="patient-birth-date" compact allowClear />
        <div><SelectMenu label="نوع بیمه" value={initialCoverage} onChange={onInitialCoverageChange} disabled={registering || insuranceUnavailable} searchable testId="desk-registration-insurance" options={[
          {value:"",label:"نامشخص"},
          {value:"UNINSURED",label:"بدون بیمه / آزاد"},
          ...insurers.map(item => ({value:item.id,label:item.insurer_name})),
        ]} />{insuranceUnavailable ? <p className="ds-hint">فهرست بیمه در دسترس نیست. <button type="button" onClick={onRetryInsurance} disabled={registering} className="underline">تلاش مجدد</button></p> : null}</div>
      </div>
      <div className="grid items-start gap-3 lg:grid-cols-2">
        <div className="space-y-1">
          <span className="ds-field-label">نوع شناسه</span>
          <SegmentedControl label="نوع شناسه" value={identityType} options={IDENTITY_OPTIONS}
            onChange={onIdentityTypeChange} disabled={registering} testId="desk-identity-type" />
        </div>
        {identityType === "EXCEPTION" ? (
          <TextField label="دلیل ثبت بدون شناسه (اختیاری)" data-testid="patient-identity-exception"
            value={identityExceptionReason} onChange={e => onIdentityExceptionReasonChange(e.target.value)}
            maxLength={200} autoComplete="off" disabled={registering} />
        ) : (
          <TextField label={identityType === "IR_NATIONAL_ID" ? "کد ملی" : identityType === "FOREIGN_FIDA_CODE" ? "کد فیدا" : "شماره گذرنامه"}
            data-testid="patient-national-id" value={nationalId}
            onChange={e => onNationalIdChange(identityType === "IR_NATIONAL_ID" ? normalizeNationalIdInput(e.target.value) : e.target.value)}
            inputMode={identityType === "IR_NATIONAL_ID" ? "numeric" : "text"} dir="ltr" disabled={registering}
            maxLength={identityType === "IR_NATIONAL_ID" ? 10 : 40} autoComplete="off"
            hint={identityType === "IR_NATIONAL_ID" && digits.length > 0 && !idOk ? "کد ملی نامعتبر است" : undefined} />
        )}
      </div>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" icon="plus" loading={registering} disabled={!ready || registering}
          title={submitDisabledTitle} data-testid="patient-register-submit">ثبت و ادامه</Button>
      </div>
    </form>
  );
}
