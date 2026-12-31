"use client";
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
export type Contacts={phone:string|null;national_id:string|null};
type Props = {
  contacts?:Contacts;
  patient: PatientRow;
  canUpdate: boolean;
  onSaved: (row: PatientRow, message: string) => void;
  onStale: () => void;
};

export function PatientEditForm({ contacts, patient, canUpdate, onSaved, onStale }: Props) {
  const [firstName, setFirstName] = useState(patient.first_name);
  const [lastName, setLastName] = useState(patient.last_name);
  const [birthDate, setBirthDate] = useState(patient.birth_date ?? "");
  const [birthOpen,setBirthOpen]=useState(!!birthDate);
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
        <h2 className="ds-section-title">اطلاعات اداری</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="نام" value={firstName} onChange={(e) => setFirstName(patientName(e.target.value))} required disabled={!canUpdate} maxLength={120} data-testid="patient-first-name" />
          <TextField label="نام خانوادگی" value={lastName} onChange={(e) => setLastName(patientName(e.target.value))} required disabled={!canUpdate} maxLength={120} data-testid="patient-last-name" />
          {contacts && <>
            <label className="ds-field-label">شماره تلفن
              <DigitCounterInput kind="phone" localPhone validateOnBlur dir="ltr" value={mobile??contacts.phone??""} onValueChange={setMobile} disabled={!canUpdate||busy} data-testid="edit-phone"/>
            </label>
            <label className="ds-field-label">کد ملی
              <DigitCounterInput kind="national_id" validateOnBlur dir="ltr" value={national??contacts.national_id??""} onValueChange={setNational} disabled={!canUpdate||busy} data-testid="edit-national"/>
            </label>
          </>}
          {birthOpen ? <JalaliDateField label="تاریخ تولد" value={birthDate} onChange={setBirthDate} max={tehranTodayYmd()} disabled={!canUpdate} testId="patient-birth-date" allowClear /> :
            <Button variant="subtle" icon="plus" disabled={!canUpdate} onClick={()=>setBirthOpen(true)}>افزودن تاریخ تولد</Button>}
          <span className="self-center ds-hint">شماره پرونده <b data-testid="patient-dossier">{patient.dossier_number??"—"}</b></span>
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
