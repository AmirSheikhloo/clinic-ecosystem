"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { useToast } from "@/components/feedback/Toast";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { apiJson } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";

type Status = "RECORDED" | "UNINSURED" | "UNKNOWN";
export type Coverage = {supplementary_id:string|null;supplementary_name:string|null;coverage_status:Status;insurer_id:string|null;insurer_name:string|null;version:number;
  can_edit:boolean;insurers:{id:string;insurer_name:string}[]};
const options: {value:Status;label:string}[] = [
  {value:"RECORDED",label:"دارای بیمه"}, {value:"UNINSURED",label:"فاقد بیمه"}, {value:"UNKNOWN",label:"نامشخص"},
];

export function PatientInsurance({patientId,onChanged,inline=false}: {inline?:boolean;patientId:string;onChanged?:()=>void}) {
  const [open,setOpen] = useState(inline);
  const route = `/api/v1/patients/${patientId}/insurance`;
  const query = useApiQuery<Coverage>(open ? route : null,"بارگذاری اطلاعات بیمه ناموفق بود");
  return <section className="ds-card p-4" data-testid="patient-insurance">
    {!inline && <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="ds-section-title">وضعیت بیمه</h2>
      <Button size="sm" variant="subtle" data-testid="patient-insurance-toggle" aria-expanded={open} onClick={()=>setOpen(!open)}>
        {open ? "بستن اطلاعات بیمه" : "مشاهدهٔ بیمه"}
      </Button>
    </div>}
    {open ? <div className="mt-3 space-y-3">
      {query.error ? <Alert>{query.error.message}</Alert> : null}
      {query.loading ? <p role="status" className="ds-hint">در حال دریافت اطلاعات بیمه…</p> : null}
      {query.data && !query.error ? <>
        {(!inline||!query.data.can_edit)&&<p data-testid="patient-insurance-current">{options.find(item=>item.value===query.data?.coverage_status)?.label ?? "نامشخص"}
          {query.data.insurer_name ? ` · ${query.data.insurer_name}` : ""} · تکمیلی {query.data.supplementary_name??"ثبت نشده"}</p>}
        {query.data.can_edit ? <InsuranceForm key={query.data.version} coverage={query.data} route={route} onSaved={()=>{query.reload();onChanged?.();}}/> : null}
      </> : null}
    </div> : null}
  </section>;
}

function InsuranceForm({coverage,route,onSaved}: {coverage:Coverage;route:string;onSaved:()=>void}) {
  const [status,setStatus] = useState<Status>(coverage.coverage_status);
  const [supplementary,setSupplementary]=useState(coverage.supplementary_id??"");
  const [insurer,setInsurer] = useState(coverage.insurer_id ?? "");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState<string|null>(null);
  const toast = useToast();
  const optionsInsurer = coverage.insurers.map(item=>({value:item.id,label:item.insurer_name}));
  const valid = status !== "RECORDED" || optionsInsurer.some(item=>item.value===insurer);

  async function save() {
    if (busy || !valid) return;
    setBusy(true);
    setError(null);
    try {
      const result = await apiJson(route,{method:"PUT",body:{coverage_status:status,insurer_id:status==="RECORDED" ? insurer : null,
        supplementary_id:supplementary||null,expected_version:coverage.version},fallbackMessage:"ثبت بیمه ناموفق بود"});
      if (result.ok) {toast.success("اطلاعات بیمه ذخیره شد");onSaved();}
      else if (result.status===412) {toast.failure("اطلاعات بیمه تغییر کرده است. آخرین نسخه بارگذاری شد.");onSaved();}
      else setError(result.message);
    } finally {setBusy(false);}
  }

  return <form className="grid items-end gap-3 sm:grid-cols-2" onSubmit={event=>{event.preventDefault();void save();}}>
    <SelectMenu label="وضعیت پوشش" value={status} options={options} disabled={busy}
      onChange={value=>setStatus(value as Status)} testId="insurance-status"/>
    {status==="RECORDED" ? <SelectMenu label="شرکت بیمه" value={insurer} options={optionsInsurer} onChange={setInsurer}
      disabled={busy} searchable testId="insurance-company" emptyLabel="شرکت بیمهٔ فعالی ثبت نشده است"/> : null}
    <SelectMenu label="بیمه تکمیلی" value={supplementary} options={[{value:"",label:"ثبت نشده"},...optionsInsurer]}
      onChange={setSupplementary} disabled={busy} searchable testId="insurance-supplementary"/>
    <Button className="justify-self-start" type="submit" disabled={busy || !valid} loading={busy} data-testid="insurance-save">ذخیرهٔ بیمه</Button>
    {error ? <div className="sm:col-span-2"><Alert>{error}</Alert></div> : null}
    <p className="ds-hint sm:col-span-2">این اطلاعات در پرونده ثبت می‌شود. مبلغ خدمات بر اساس تعرفهٔ کلینیک است.</p>
  </form>;
}
