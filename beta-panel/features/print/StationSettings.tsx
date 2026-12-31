"use client";
import { useEffect, useState } from "react";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";

export type Slip = [string,string][];
type Station = {names:string[];name?:string;width?:number};
declare global {
  interface Window {
    astraPrinter?: {
      list:()=>Promise<Station>;
      select:(name:string,width:number)=>Promise<boolean>;
      print:(lines:Slip)=>Promise<boolean>;
    };
  }
}
export function StationSettings(){
  const [available,setAvailable]=useState<Station>();
  const [name,setName]=useState("");
  const [width,setWidth]=useState("80");
  const [message,notify]=useState("");
  const [busy,setBusy]=useState(false);
  async function load(){
    try {
      const data=await window.astraPrinter?.list();
      if(!data)return;
      setAvailable(data);
      setName(data.name&&data.names.includes(data.name)?data.name:"");
      setWidth(String(data.width??80));
    }catch{notify("دریافت فهرست چاپگرها ناموفق بود.");}
  }
  useEffect(()=>{const t=setTimeout(()=>void load(),0);return ()=>clearTimeout(t);},[]);
  async function save(test:boolean){
    const printer=window.astraPrinter;
    if(!printer||!name||busy)return;
    setBusy(true);
    try {
      await printer.select(name,Number(width));
      if(test)await printer.print([["تست چاپ","AstraMed"],["عرض فیش",width+" میلی‌متر"],["پرداخت آزمایشی","0 تومان"]]);
      notify(test?"درخواست به صف چاپ ارسال شد.":"چاپگر این رایانه ذخیره شد.");
    }catch{notify("اتصال چاپگر و اندازه کاغذ را بررسی کنید.");}
    finally{setBusy(false);}
  }
  return <section className="ds-card p-4 space-y-3">
    <h2 className="ds-section-title">چاپگر این ایستگاه</h2>
    {!available?<p className="ds-hint">برای انتخاب چاپگر و چاپ مستقیم، پنل را در برنامه ایستگاه AstraMed باز کنید.</p>:<>
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectMenu label="چاپگر" options={available.names.map(value=>({value,label:value}))} value={name} onChange={setName} testId="station-printer"/>
        <SelectMenu label="عرض فیش" options={["58","80"].map(value=>({value,label:value+" میلی‌متر"}))} value={width} onChange={setWidth}/>
      </div>
      <p className="ds-hint">اندازه کاغذ را در تنظیمات چاپگر ویندوز هم تنظیم کنید. انتخاب برای همین رایانه ذخیره می‌شود.</p>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy||!name} onClick={()=>void save(false)}>ذخیره چاپگر</Button>
        <Button variant="subtle" disabled={busy||!name} onClick={()=>void save(true)}>ذخیره و چاپ آزمایشی</Button>
        <Button variant="ghost" disabled={busy} onClick={()=>void load()}>به‌روزرسانی فهرست</Button>
      </div>
    </>}
    {message&&<p role="status">{message}</p>}
  </section>;
}
