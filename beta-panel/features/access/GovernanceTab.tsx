"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { EmptyState } from "@/components/feedback/EmptyState";
import { QueryBoundary } from "@/components/feedback/QueryBoundary";
import { useToast } from "@/components/feedback/Toast";
import { CheckboxField } from "@/components/forms/CheckboxField";
import { SelectField } from "@/components/forms/SelectField";
import { useSession } from "@/components/session/SessionProvider";
import { DataTable } from "@/components/tables/DataTable";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Dialog } from "@/components/ui/Dialog";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { apiJson, type ApiFail } from "@/lib/api";
import { P } from "@/lib/permissions";
import type { Page } from "@/lib/types";
import { useApiQuery } from "@/lib/use-api-query";
import { StationSettings } from "@/features/print/StationSettings";
import { accountDisplayName, governanceLabel, toggleInSet, type AccountRow, type GovernanceRow } from "./types";

const GOVERNANCE_LEVELS = [
  { title: "مالک کلینیک", body: "بالاترین سطح؛ فقط مالک می‌تواند مالک یا مدیر تعیین کند و آخرین مالک قابل حذف نیست." },
  { title: "مدیر کلینیک", body: "مدیریت عملیات روزانه؛ معاون مدیر و پذیرش را می‌تواند تعیین کند، اما مالک و مدیر را نه." },
  { title: "معاون مدیر و پذیرش", body: "برچسب سازمانی؛ به‌تنهایی مجوزی نمی‌دهد و دسترسی فقط از نقش‌ها می‌آید." },
];

type Target = { person_id: string; name: string; roles: string[] };

function GovernanceDialog({ target, roles, onClose, onSaved }: { target: Target; roles: string[]; onClose: () => void; onSaved: () => void }) {
  const [selected, setSelected] = useState(target.roles);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState<ApiFail | null>(null);

  async function save() {
    setBusy(true);
    setFailure(null);
    const result = await apiJson(`/api/v1/access/governance/${target.person_id}`, {
      method: "PUT",
      body: { roles: selected },
      fallbackMessage: "تغییر نقش حاکمیتی ناموفق بود",
    });
    setBusy(false);
    setConfirming(false);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    onSaved();
  }

  return (
    <Dialog open placement="drawer" title={`نقش‌های حاکمیتی — ${target.name}`} onClose={onClose} testId="governance-dialog">
      <div className="space-y-3">
        {roles.map((role) => (
          <CheckboxField
            key={role}
            id={`gov-${role}`}
            label={governanceLabel(role)}
            hint={role === "CLINIC_OWNER" || role === "CLINIC_MANAGER" ? "فقط مالک می‌تواند این نقش را تغییر دهد" : undefined}
            checked={selected.includes(role)}
            onChange={(e) => setSelected(toggleInSet(selected, role, e.target.checked))}
            data-testid={`gov-${role}`}
          />
        ))}
        <p className="ds-hint">نقش حاکمیتی به‌تنهایی مجوزی اعطا نمی‌کند؛ تغییر نقش خودتان و حذف آخرین مالک مجاز نیست.</p>
        {failure && <Alert testId="governance-error">{failure.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>انصراف</Button>
          <Button loading={busy} onClick={() => setConfirming(true)} data-testid="governance-save">ذخیره</Button>
        </div>
      </div>
      <ConfirmDialog
        open={confirming}
        title="تأیید تغییر نقش حاکمیتی"
        confirmLabel="تأیید و ذخیره"
        tone="danger"
        busy={busy}
        testId="governance-apply-dialog"
        onCancel={() => setConfirming(false)}
        onConfirm={() => void save()}
      >
        <p>نقش‌های «{target.name}» به: {selected.length ? selected.map(governanceLabel).join("، ") : "بدون نقش حاکمیتی"} تغییر می‌کند. این تغییر در گزارش ممیزی ثبت می‌شود.</p>
      </ConfirmDialog>
    </Dialog>
  );
}

function PatientDisplaySettings(){
  const url="/api/v1/desk-policy/settings/display";
  const query=useApiQuery<{masked:boolean;version:number}>(url);
  const [busy,setBusy]=useState(false);
  const toast=useToast();
  async function change(masked:boolean) {
    if(!query.data||busy)return;
    setBusy(true);
    try{
      const r=await apiJson(url,{method:"PUT",body:{masked,version:query.data.version}});
      if(r.ok) toast.success("تنظیمات نمایش برای کل کلینیک ذخیره شد");
      else toast.failure(r.message);
      query.reload();
    }finally{setBusy(false);}
  }
  return <section className="ds-card p-4 space-y-3">
    <h2 className="ds-section-title">حریم خصوصی و نمایش اطلاعات</h2>
    <label className="flex gap-2"><input type="checkbox" data-testid="mask-patient-contacts"
      disabled={busy||!query.data||query.refreshing||!!query.error} checked={query.data?.masked??false}
      onChange={e=>void change(e.target.checked)}/>نمایش ستاره‌دار کد ملی و تلفن بیماران</label>
    <p className="ds-hint">این تنظیم برای همه کاربران کلینیک از بارگذاری بعدی اطلاعات اعمال می‌شود.</p>
    {query.error && <Alert>{query.error.message}</Alert>}
  </section>
}

function IdleSettings(){
  const path="/api/v1/desk-policy/session/idle";
  const policy=useApiQuery<{minutes:number|null;version:number}>(path,"بارگذاری تنظیمات نشست ناموفق بود");
  const [minutes,setMinutes]=useState<number>();
  const [busy,setBusy]=useState(false);
  const toast=useToast();
  const current=minutes??policy.data?.minutes??15;
  async function save(){
    if(!policy.data||busy)return;
    setBusy(true);
    try{
      const result=await apiJson(path,{method:"PUT",body:{minutes:current,version:policy.data.version}});
      if(result.ok){toast.success("برای ورودهای بعدی ذخیره شد");setMinutes(undefined);policy.reload();}
      else {toast.failure(result.message);policy.reload();}
    }finally{setBusy(false);}
  }
  return <section className="ds-card p-4 space-y-3" data-testid="idle-settings">
    <h2 className="ds-section-title">خروج خودکار کارکنان</h2>
    <label className="flex gap-2"><input type="checkbox" checked={current!==0} disabled={busy||!policy.data} onChange={e=>setMinutes(e.target.checked?15:0)}/>خروج در صورت عدم فعالیت</label>
    {current!==0 && <label>زمان انتظار (۵ تا ۱۲۰ دقیقه)<input className="ds-input" type="number" min={5} max={120} value={current<0?"":current} disabled={busy||!policy.data} onChange={e=>setMinutes(+e.target.value>0?+e.target.value:-1)}/></label>}
    <p className="ds-hint">تغییرات از ورود بعدی اعمال می‌شود. حداکثر زمان هر نشست ۱۲ ساعت است.</p>
    {policy.error&&<Alert>{policy.error.message}</Alert>}
    <Button disabled={busy||!policy.data||!!policy.error||!Number.isInteger(current)||(current!==0&&(current<5||current>120))} onClick={save}>ذخیره تنظیمات خروج</Button>
  </section>
}

function ReceiptBrandSettings(){
  const path="/api/v1/desk-policy/receipt-brand";
  const query=useApiQuery<{clinic_name:string;show_software_name:boolean;version:number}>(path);
  const [name,setName]=useState<string>();
  const [show,setShow]=useState<boolean>();
  const [busy,setBusy]=useState(false);
  const toast=useToast();
  const clinicName=name??query.data?.clinic_name??"";
  const showSoftware=show??query.data?.show_software_name??true;
  async function save(){
    if(!query.data||busy)return;
    setBusy(true);
    try{
      const r=await apiJson(path,{method:"PUT",body:{clinic_name:clinicName.trim(),show_software_name:showSoftware,version:query.data.version}});
      if(r.ok){toast.success("تنظیمات قبض ذخیره شد");setName(undefined);setShow(undefined);}
      else toast.failure(r.message);
      query.reload();
    }finally{setBusy(false);}
  }
  return <section className="ds-card p-4 space-y-3" data-testid="receipt-brand-settings">
    <h2 className="ds-section-title">سربرگ و پابرگ قبض</h2>
    <label>نام مرکز درمانی<input className="ds-input" value={clinicName} maxLength={120} disabled={busy||!query.data} onChange={e=>setName(e.target.value)}/></label>
    <label className="flex gap-2"><input type="checkbox" checked={showSoftware} disabled={busy||!query.data} onChange={e=>setShow(e.target.checked)}/>نمایش نام کوچک AstraMed در پایین قبض</label>
    {query.error&&<Alert>{query.error.message}</Alert>}
    <Button disabled={busy||!query.data||query.refreshing||!!query.error||!clinicName.trim()} onClick={()=>void save()}>ذخیره تنظیمات قبض</Button>
  </section>
}
export function GovernanceTab() {
  const { can, reload: reloadSession } = useSession();
  const toast = useToast();
  const [refresh, setRefresh] = useState(0);
  const [target, setTarget] = useState<Target | null>(null);
  const [pick, setPick] = useState("");
  const canManage = can(P.governanceManage);
  const list = useApiQuery<{ items: GovernanceRow[] }>("/api/v1/access/governance", "بارگذاری نقش‌های حاکمیتی ناموفق بود", refresh);
  const catalog = useApiQuery<{ governance_roles: string[] }>(can(P.rolesView) ? "/api/v1/access/permissions" : null);
  const accounts = useApiQuery<Page<AccountRow>>(
    canManage && can(P.accountsView) ? "/api/v1/access/accounts?limit=100" : null,
    "بارگذاری حساب‌ها ناموفق بود",
    refresh,
  );
  const roles = catalog.data?.governance_roles ?? ["CLINIC_OWNER", "CLINIC_MANAGER", "DEPUTY_ADMIN", "RECEPTIONIST"];

  return (
    <div className="space-y-4" role="tabpanel" id="panel-governance" aria-labelledby="tab-governance">
      <section className="grid gap-3 md:grid-cols-3" aria-label="تفاوت سطوح مدیریتی" data-testid="governance-levels">
        {GOVERNANCE_LEVELS.map((level) => (
          <div key={level.title} className="ds-card space-y-1 p-3">
            <p className="font-semibold text-[var(--ds-heading)]">{level.title}</p>
            <p className="text-sm text-[var(--ds-text-muted)]">{level.body}</p>
          </div>
        ))}
      </section>
      {canManage && <><PatientDisplaySettings/><ReceiptBrandSettings/><StationSettings/><IdleSettings/></>}
      {canManage && accounts.data && (
        <div className="flex flex-wrap items-end gap-2">
          <SelectField label="افزودن نقش حاکمیتی به کاربر" value={pick} onChange={(e) => setPick(e.target.value)} data-testid="governance-pick">
            <option value="">انتخاب کاربر…</option>
            {accounts.data.items.map((a) => <option key={a.account_id} value={a.person_id}>{accountDisplayName(a)}</option>)}
          </SelectField>
          <Button
            variant="ghost"
            disabled={!pick}
            title={!pick ? "ابتدا کاربر را انتخاب کنید" : undefined}
            onClick={() => {
              const account = accounts.data?.items.find((a) => a.person_id === pick);
              if (account) setTarget({ person_id: account.person_id, name: accountDisplayName(account), roles: account.governance_roles });
            }}
            data-testid="governance-pick-open"
          >
            ویرایش نقش‌ها
          </Button>
        </div>
      )}
      <QueryBoundary loading={list.loading && !list.data} error={list.error} deniedWhat="مشاهدهٔ نقش‌های حاکمیتی" onRetry={list.reload}>
        {list.data && (
          <DataTable
            rows={list.data.items}
            rowKey={(r) => r.person_id}
            rowTestId="governance-row"
            empty={<EmptyState icon="access" title="هنوز نقش حاکمیتی تعریف نشده است" />}
            columns={[
              { key: "name", header: "شخص", cell: (r) => `${r.first_name} ${r.last_name}` },
              { key: "roles", header: "نقش‌ها", cell: (r) => <span className="flex flex-wrap gap-1">{r.roles.map((g) => <StatusBadge key={g} tone="warn">{governanceLabel(g)}</StatusBadge>)}</span> },
              {
                key: "actions",
                header: "",
                cell: (r) =>
                  canManage ? (
                    <Button variant="subtle" size="sm" onClick={() => setTarget({ person_id: r.person_id, name: `${r.first_name} ${r.last_name}`, roles: r.roles })} data-testid="governance-edit">ویرایش</Button>
                  ) : null,
              },
            ]}
          />
        )}
      </QueryBoundary>
      {target && (
        <GovernanceDialog
          key={target.person_id}
          target={target}
          roles={roles}
          onClose={() => setTarget(null)}
          onSaved={() => { setTarget(null); setPick(""); toast.success("نقش‌های حاکمیتی به‌روزرسانی شد"); setRefresh((v) => v + 1); reloadSession(); }}
        />
      )}
    </div>
  );
}
