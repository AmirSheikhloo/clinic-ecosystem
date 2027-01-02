"use client";
import { useEffect, useState } from "react";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Alert } from "@/components/feedback/Alert";
import { useApiQuery } from "@/lib/use-api-query";
import { apiJson } from "@/lib/api";
import { buildSlip, type ReceiptBrand } from "./receiptSlip";
import { ReceiptPreview } from "./ReceiptPreview";

export type Slip = [string,string][];
type Station = {names:string[];name?:string;width?:number;autoPrint?:boolean,prompt?:boolean};
declare global {
  interface Window {
    astraPrinter?: {
      list:()=>Promise<Station>;
      select:(name:string,width:number,autoPrint?:boolean,prompt?:boolean)=>Promise<boolean>;
      print:(lines:Slip)=>Promise<boolean>;
    };
  }
}
export function StationSettings(){
  const path="/api/v1/desk-policy/receipt-brand";
  const query=useApiQuery<ReceiptBrand & {version:number}>(path);
  const [clinic,setClinic]=useState<string>();
  const clinicName=clinic??query.data?.clinic_name??"";
  const [available,setAvailable]=useState<Station>();
  const [name,setName]=useState("");
  const [width,setWidth]=useState("80");
  const [prompt,setPrompt]=useState(false);
  const [autoPrint,setAutoPrint]=useState(false);
  const [message,notify]=useState("");
  const [busy,setBusy]=useState(false);
  const [preview,setPreview]=useState(false);
  const sample = buildSlip({clinic_name:clinicName||"مرکز درمانی",invoice_number:"نمونه",dossier_number:"10001",patient_display:"بیمار نمونه",
    jalali_date:"1405/10/11",time:"16:20",lines:[{description:"ماساژ درمانی",provider_name:"درمانگر نمونه",course_session_hint:"2 از 5",
      gross_irr:4800000,discount_irr:500000,amount_irr:4300000,paid_irr:2000000,outstanding_irr:2300000},
      {description:"روغن ماساژ",quantity_scaled:2,gross_irr:200000,discount_irr:0,amount_irr:200000,paid_irr:0,outstanding_irr:200000}],
    discount_irr:500000,total_payable_irr:4500000,paid_irr:2000000,outstanding_irr:2500000});
  sample[1]=["__title__","نمونه آزمایشی — فاقد اعتبار مالی"];
  async function load(){
    try {
      const data=await window.astraPrinter?.list();
      if(!data)return;
      setAvailable(data);
      setName(data.name&&data.names.includes(data.name)?data.name:"");
      setWidth(data.width===58?"58":"80");
      setAutoPrint(data.autoPrint===true);setPrompt(data.prompt===true);
    }catch{notify("دریافت فهرست چاپگرها ناموفق بود.");}
  }
  useEffect(()=>{const t=setTimeout(()=>void load(),0);return ()=>clearTimeout(t);},[]);
  async function save(){
    if(!query.data||busy||!clinicName.trim())return;
    setBusy(true);
    try {
      const result=await apiJson(path,{method:"PUT",body:{clinic_name:clinicName.trim(),version:query.data.version}});
      if(!result.ok){notify(result.message);query.reload();return;}
      setClinic(undefined);query.reload();
      if(available&&window.astraPrinter&&name){
        try{if(!await window.astraPrinter.select(name,Number(width),autoPrint,prompt)) throw Error("Printer not saved");}
        catch{notify("نام مرکز ذخیره شد؛ ذخیره چاپگر این ایستگاه ناموفق بود.");return;}
      }
      notify("تنظیمات ذخیره شد.");
    }finally{setBusy(false);}
  }
  async function testPrint(){
    const printer=window.astraPrinter;
    if(!printer||!name||busy)return;
    setBusy(true);
    try{
      // Test selected printer explicitly without registering any payment.
      if(!await printer.select(name,Number(width),autoPrint,prompt))throw Error("Printer not saved");
      if(!await printer.print(sample))throw Error("Print rejected");
      notify("نمونه آزمایشی به صف چاپ ارسال شد؛ تنظیمات چاپگر این ایستگاه ذخیره شد.");
    }catch{notify("اتصال چاپگر و اندازه کاغذ را بررسی کنید.");}
    finally{setBusy(false);}
  }
  return <section className="ds-card p-4 space-y-4" data-testid="print-settings">
    <h2 className="ds-section-title">چاپ و صورتحساب</h2>
    <label className="block space-y-1">نام مرکز درمانی<input className="ds-input" data-testid="receipt-clinic-name" value={clinicName} maxLength={120} disabled={busy||!query.data} onChange={e=>setClinic(e.target.value)}/></label>
    {query.error&&<Alert>{query.error.message}</Alert>}
    <div className="border-t border-[var(--ds-border)] pt-4 space-y-3">
      <h3 className="font-semibold">چاپگر این ایستگاه</h3>
      {!available?<p className="ds-hint">برای انتخاب چاپگر و چاپ مستقیم بدون پنجره تأیید، پنل را در برنامهٔ ویندوز پذیرش (AstraMed) باز کنید.</p>:
        <SelectMenu label="چاپگر" options={available.names.map(value=>({value,label:value}))} value={name} onChange={setName} testId="station-printer"/>}
      <SelectMenu label="عرض کاغذ" options={["58","80"].map(value=>({value,label:value+" میلی‌متر"}))} value={width} onChange={setWidth} testId="station-paper-width"/>
      <label className="flex gap-2 items-center"><input type="checkbox" data-testid="station-auto-print" checked={autoPrint} disabled={!available||busy||!name} onChange={e=>{setAutoPrint(e.target.checked);setPrompt(false)}}/>چاپ خودکار پس از ثبت صورتحساب</label>
      <label className="flex gap-2 items-center"><input type="checkbox" checked={prompt} disabled={!available||busy||!name} onChange={e=>{setPrompt(e.target.checked);setAutoPrint(false)}}/>انتخاب و تأیید چاپگر در هر چاپ</label>
      {available&&!prompt&&!autoPrint&&<p className="ds-hint">با دکمهٔ چاپ، فیش مستقیم به چاپگر انتخاب‌شده ارسال می‌شود.</p>}
      <p className="ds-hint">نام مرکز برای کل مجموعه است. چاپگر، عرض کاغذ و چاپ خودکار برای همین رایانه ذخیره می‌شوند.</p>
    </div>
    <div className="flex flex-wrap gap-2">
      <Button disabled={busy||!query.data||query.refreshing||!!query.error||!clinicName.trim()} onClick={()=>void save()} data-testid="save-print-settings">ذخیره تنظیمات</Button>
      <Button variant="subtle" onClick={()=>setPreview(true)}>پیش‌نمایش قبض</Button>
      <Button variant="subtle" disabled={busy||!name||!available} onClick={()=>void testPrint()}>چاپ آزمایشی</Button>
      {available&&<Button variant="ghost" disabled={busy} onClick={()=>void load()}>به‌روزرسانی فهرست</Button>}
    </div>
    {message&&<p role="status">{message}</p>}
    {preview&&<Dialog title="پیش‌نمایش قبض آزمایشی" open onClose={()=>setPreview(false)} testId="settings-receipt-preview"><ReceiptPreview rows={sample} width={width==="58"?58:80}/></Dialog>}
  </section>;
}
