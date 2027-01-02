"use client";
import {SegmentedControl} from "@/components/forms/SegmentedControl";
import {SelectMenu} from "@/components/forms/SelectMenu";
import type {Coverage} from "./PatientInsurance";
import {patientName} from "@/lib/format/patient-name";

import { useState, type FormEvent } from "react";
import { Alert } from "@/components/feedback/Alert";
import { JalaliDateField } from "@/components/forms/jalali/JalaliDateField";
import { TextField } from "@/components/forms/TextField";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { apiJson, type ApiFail } from "@/lib/api";
import { tehranTodayYmd } from "@/lib/tehran";
import type { PatientRow } from "./types";

import {isValidNationalIdChecksum} from "@/lib/national-id";
import {isValidDeskPhone} from "@/lib/phone";
import {DigitCounterInput} from "@/components/forms/DigitCounterInput";
export type Contacts={masked?:boolean;phone:string|null;national_id:string|null};
type Props = {
  coverage?:Coverage;
  contacts?:Contacts;
  patient: PatientRow;
  canUpdate: boolean;
  onSaved: (row: PatientRow, message: string) => void;
  onStale: () => void;
};

export function PatientEditForm({ coverage,contacts, patient, canUpdate, onSaved, onStale }: Props) {
  const [firstName, setFirstName] = useState(patient.first_name);
  const [lastName, setLastName] = useState(patient.last_name);
  const [gender, setGender] = useState(patient.gender ?? "");
  const [birthDate, setBirthDate] = useState(patient.birth_date ?? "");
  const [birthOpen,setBirthOpen]=useState(!!birthDate);
  const [base,setBase]=useState<string>();
  const [extra,setExtra]=useState<string>();
  const insurer=base??coverage?.insurer_id??(coverage?.coverage_status==="UNINSURED"?"UNINSURED":"");
  const supplementary=extra??coverage?.supplementary_id??"";
  const options=coverage?.insurers.map(i=>({value:i.id,label:i.insurer_name}))??[];
  const [mobile,setMobile]=useState<string>();
  const [national,setNational]=useState<string>();
  const phoneChanged=mobile!==undefined && mobile!==(contacts?.phone??"");
  const idChanged=national!==undefined && national!==(contacts?.national_id??"");
  const invalid=(phoneChanged&&!isValidDeskPhone(mobile))||(idChanged&&(!/^\d{10}$/.test(national)||!isValidNationalIdChecksum(national)));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiFail | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !canUpdate || invalid) return;
    setBusy(true);
    setFailure(null);
    const result = await apiJson<PatientRow>(`/api/v1/patients/${patient.patient_profile_id}`, {
      method: "PATCH",
      version: patient.aggregate_version,
      body: {
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        birth_date: birthDate || null,
        ...(gender&&gender!==patient.gender?{gender}:{}),
        ...(coverage?.can_edit && (base!==undefined||extra!==undefined)?{coverage:{
          expected_version:coverage.version, supplementary_id:supplementary||null,
          coverage_status:insurer==="UNINSURED"?"UNINSURED":insurer?"RECORDED":"UNKNOWN",
          insurer_id:insurer && insurer!=="UNINSURED"?insurer:null,
        }}:{}),
        ...(phoneChanged?{phone:mobile}:{}), ...(idChanged?{national_id:national}:{}),
      },
      fallbackMessage: "ذخیرهٔ تغییرات ناموفق بود",
    });
    setBusy(false);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    onSaved(result.data, "اطلاعات بیمار به‌روزرسانی شد");
  }

  const stale = failure?.status === 412;

  return (
    <Card>
      <form onSubmit={save} className="space-y-3" data-testid="patient-edit-form">
        <div className="flex items-center justify-between gap-3">
          <h2 className="ds-section-title">مشخصات بیمار</h2>
          <span className="patient-file-tag">پرونده <b dir="ltr" data-testid="patient-dossier">{patient.dossier_number??"—"}</b></span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="نام" value={firstName} onChange={(e) => setFirstName(patientName(e.target.value))} required disabled={!canUpdate} maxLength={120} data-testid="patient-first-name" />
          <TextField label="نام خانوادگی" value={lastName} onChange={(e) => setLastName(patientName(e.target.value))} required disabled={!canUpdate} maxLength={120} data-testid="patient-last-name" />
          {contacts && !contacts.masked && <>
            <DigitCounterInput label="شماره تلفن" kind="phone" localPhone validateOnBlur dir="ltr" value={mobile??contacts.phone??""} onValueChange={setMobile} disabled={!canUpdate||busy} data-testid="edit-phone"/>
            <DigitCounterInput label="کد ملی" kind="national_id" validateOnBlur dir="ltr" value={national??contacts.national_id??""} onValueChange={setNational} disabled={!canUpdate||busy} data-testid="edit-national"/>
          </>}
          {contacts?.masked && <p className="ds-hint sm:col-span-2">نمایش شماره تماس و کد ملی در تنظیمات کلینیک محدود شده است.</p>}
          {coverage?.can_edit && <>
            <SelectMenu label="نوع بیمه" value={insurer} onChange={setBase} searchable disabled={busy} testId="edit-insurance"
              options={[{value:"",label:"نامشخص"},{value:"UNINSURED",label:"بدون بیمه / آزاد"},...options]}/>
            <SelectMenu label="بیمه تکمیلی" value={supplementary} onChange={setExtra} searchable disabled={busy} testId="edit-supplementary"
              options={[{value:"",label:"ثبت نشده"},...options]}/>
          </>}
          <div className="desk-edit-gender"><span className="ds-field-label">جنسیت</span>
            <SegmentedControl animated label="جنسیت" value={gender} onChange={v=>setGender(v)} disabled={!canUpdate||busy} testId="edit-gender"
              options={[{value:"MALE",label:"مرد",testId:"edit-gender-male"},{value:"FEMALE",label:"زن",testId:"edit-gender-female"}]}/>
          </div>
          <div className="desk-birth-slot">{birthOpen ? <JalaliDateField label="تاریخ تولد" value={birthDate} onChange={setBirthDate} max={tehranTodayYmd()} disabled={!canUpdate} testId="patient-birth-date" allowClear /> :
            <Button variant="subtle" icon="plus" disabled={!canUpdate} onClick={()=>setBirthOpen(true)}>افزودن تاریخ تولد</Button>}</div>

        </div>
        {failure && (
          <div className="space-y-2" data-testid="patient-edit-error">
            <Alert>{stale ? "این پرونده در این فاصله توسط کاربر دیگری تغییر کرده است." : failure.message}</Alert>
            {stale && (
              <Button variant="ghost" onClick={onStale} data-testid="patient-reload">
                بارگذاری مجدد آخرین نسخه
              </Button>
            )}
          </div>
        )}
        {canUpdate ? (
          <Button
            type="submit"
            loading={busy}
            disabled={!!invalid || !firstName.trim() || !lastName.trim()}
            title={
              !firstName.trim() || !lastName.trim()
                ? "نام و نام خانوادگی الزامی است"
                : undefined
            }
            data-testid="patient-save"
          >
            {busy ? "در حال ذخیره…" : "ذخیره تغییرات"}
          </Button>
        ) : (
          <p className="text-sm text-[var(--ds-text-muted)]">شما مجوز ویرایش اطلاعات بیمار را ندارید.</p>
        )}
      </form>
    </Card>
  );
}
