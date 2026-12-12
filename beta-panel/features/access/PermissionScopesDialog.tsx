"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { useToast } from "@/components/feedback/Toast";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { apiJson } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import type { PermissionDef, RoleRow } from "./types";

type Option = { id:string; label:string };
type Scope = { scope_mode:"ALL"|"FILTER"; department_id:string|null; service_id:string|null; provider_resource_id:string|null };
type Entry = { code:string; scopes:Scope[]; revision:string; can_edit:boolean };
type Payload = { permissions:Entry[]; departments:Option[]; services:Option[]; practitioners:Option[] };
const unrestricted:Scope = {scope_mode:"ALL",department_id:null,service_id:null,provider_resource_id:null};

export function PermissionScopesDialog({role,catalog,onClose,onSaved}: {role:RoleRow;catalog:PermissionDef[];onClose:()=>void;onSaved:()=>void}) {
  const route = "/api/v1/access/roles/"+role.role_id+"/permission-scopes";
  const query = useApiQuery<Payload>(route,"بارگذاری محدودهٔ دسترسی ناموفق بود");
  const [code,setCode] = useState("");
  const names = new Map(catalog.map(item=>[item.code,item.label_fa]));
  const entry = query.data?.permissions.find(item=>item.code===code);

  return <Dialog open size="lg" title={"محدودهٔ دسترسی · "+role.role_name} onClose={onClose} testId="role-scopes-dialog">
    <div className="space-y-4">
      {query.loading ? <p role="status" className="ds-hint">در حال دریافت مجوزها…</p> : null}
      {query.error ? <Alert>{query.error.message}</Alert> : null}
      {query.data ? <>
        <SelectMenu label="مجوز نقش" value={code} searchable testId="role-scope-permission" onChange={setCode}
          options={query.data.permissions.map(item=>({value:item.code,label:names.get(item.code)??item.code}))} />
        {entry ? <ScopeForm key={entry.code+entry.revision} entry={entry} data={query.data} route={route} onSaved={()=>{query.reload();onSaved();}} /> : null}
      </> : null}
    </div>
  </Dialog>;
}

function ScopeForm({entry,data,route,onSaved}: {entry:Entry;data:Payload;route:string;onSaved:()=>void}) {
  const [scopes,setScopes] = useState(entry.scopes);
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState<string>();
  const toast = useToast();
  const mode = scopes.length===0 ? "none" : scopes[0].scope_mode;
  const disabled = !entry.can_edit || saving;
  const valid = scopes.every(row=>row.scope_mode==="ALL"||row.department_id||row.service_id||row.provider_resource_id);

  function setMode(value:string) {
    setScopes(value==="none"?[]:value==="ALL"?[unrestricted]:[{...unrestricted,scope_mode:"FILTER"}]);
  }

  async function save() {
    if (disabled || !valid) return;
    setSaving(true);
    setError(undefined);
    const result = await apiJson(route+"/"+encodeURIComponent(entry.code),{method:"PUT",
      body:{scopes,expected_revision:entry.revision},fallbackMessage:"ذخیرهٔ محدوده ناموفق بود"});
    setSaving(false);
    if (!result.ok) {
      if (result.status===412) { toast.failure("محدوده تغییر کرده است. آخرین نسخه بارگذاری شد."); onSaved(); }
      else setError(result.message);
      return;
    }
    toast.success("محدودهٔ دسترسی ذخیره شد");
    onSaved();
  }

  const fields = [
    {key:"department_id",label:"بخش",options:data.departments},
    {key:"service_id",label:"خدمت",options:data.services},
    {key:"provider_resource_id",label:"درمانگر",options:data.practitioners},
  ] as const;

  return <form className="space-y-4" onSubmit={event=>{event.preventDefault();void save();}}>
    <SelectMenu label="نوع محدوده" value={mode} onChange={setMode} disabled={disabled} testId="role-scope-mode"
      options={[{value:"none",label:"دسترسی غیرفعال"},{value:"FILTER",label:"محدود به انتخاب‌ها"},{value:"ALL",label:"همهٔ کلینیک"}]} />
    {mode==="FILTER" ? <>
      <p className="ds-hint">همهٔ انتخاب‌های یک ردیف باید برقرار باشند. برای بخش‌های دیگر یک ردیف جدا اضافه کنید.</p>
      {scopes.map((row,index)=><div key={index} className="grid items-end gap-2 border-b border-[var(--ds-border)] pb-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
        {fields.map(field=><SelectMenu key={field.key} label={field.label} value={row[field.key]??""} searchable disabled={disabled}
          options={[{value:"",label:"همه"},...field.options.map(option=>({value:option.id,label:option.label}))]}
          onChange={value=>setScopes(scopes.map((item,position)=>position===index?{...item,[field.key]:value||null}:item))}
          testId={"role-scope-"+field.key+"-"+index} />)}
        <Button size="sm" variant="danger" disabled={disabled} onClick={()=>setScopes(scopes.filter((_,position)=>position!==index))}>حذف</Button>
      </div>)}
      <Button size="sm" variant="subtle" disabled={disabled||scopes.length>=40}
        onClick={()=>setScopes([...scopes,{...unrestricted,scope_mode:"FILTER"}])}>افزودن ردیف</Button>
    </> : null}
    {error ? <Alert>{error}</Alert> : null}
    <Button type="submit" disabled={disabled||!valid} loading={saving} data-testid="role-scope-save">ذخیرهٔ محدوده</Button>
  </form>;
}
