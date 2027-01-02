"use client";
import {useState} from "react";
import {Button} from "@/components/ui/Button";
import {SelectMenu} from "@/components/forms/SelectMenu";
import type {ReceptionStockPlan} from "@/lib/booking";

type StockItem = {item_id:string;item_name:string;unit_code:string;quantity_scale:number;default_quantity_scaled:number};
export type StockCatalog = {enabled:boolean;bom_version:string|null;items:StockItem[]};
export type StockDraft = {version:string|null;quantities:Record<string,number>};
const defaults = (catalog:StockCatalog):StockDraft => ({
  version:catalog.bom_version,
  quantities:Object.fromEntries(catalog.items.filter(i=>i.default_quantity_scaled>0).map(i=>[i.item_id,i.default_quantity_scaled])),
});
export function stockPlanFromDraft(catalog:StockCatalog,draft?:StockDraft):ReceptionStockPlan|null {
  const d=draft??defaults(catalog);
  const items=Object.entries(d.quantities);
  if(d.version!==catalog.bom_version || items.length>40 || items.some(([id,q])=>!catalog.items.some(i=>i.item_id===id)||!Number.isSafeInteger(q)||q<=0||q>1000000000))return null;
  return {expected_bom_version:d.version,items:items.map(([item_id,quantity_scaled])=>({item_id,quantity_scaled}))};
}

export function ConsumableEditor({catalog,draft,onChange,disabled}:{catalog:StockCatalog;draft?:StockDraft;onChange:(draft:StockDraft)=>void;disabled:boolean}){
  const [addId,setAddId]=useState("");
  const d=draft??defaults(catalog);
  const available=catalog.items.filter(i=>!(i.item_id in d.quantities));
  const update=(quantities:Record<string,number>)=>onChange({version:d.version,quantities});
  const valid=stockPlanFromDraft(catalog,d);
  if(!catalog.items.length && !Object.keys(d.quantities).length)return null;
  return <section className="space-y-3 rounded-xl border border-slate-200 p-3" data-testid="desk-consumables">
    <div><h3 className="ds-section-title">اقلام مصرفی خدمت</h3><p className="ds-hint">پیشنهاد مدیر را می‌توانید تغییر دهید. موجودی هنگام ثبت انجام خدمت کسر می‌شود.</p></div>
    {!valid ? <p role="alert" className="ds-field-error">اقلام یا مقدارها نامعتبر شده‌اند. پیشنهادهای جدید را بازیابی یا مقدارها را اصلاح کنید.</p> : null}
    {Object.entries(d.quantities).map(([id,q])=>{
      const item=catalog.items.find(i=>i.item_id===id);
      const factor=10**(item?.quantity_scale??0);
      return <div key={id} className="flex flex-wrap items-center gap-2">
        <span className="min-w-32 flex-1 text-sm">{item?.item_name??"قلم غیرفعال"}</span>
        <input aria-label={`مقدار ${item?.item_name??"قلم"}`} className="ds-input w-24" type="number" min={1/factor} step={1/factor}
          value={q>0?q/factor:""} disabled={disabled} onChange={e=>{
            const raw=e.currentTarget.value;const scaled=Number(raw)*factor;
            update({...d.quantities,[id]:raw && Number.isFinite(scaled)&&Math.abs(scaled-Math.round(scaled))<1e-6?Math.round(scaled):0});
          }}/>
        <span className="text-sm">{item?.unit_code==="EA"?"عدد":item?.unit_code}</span>
        <Button type="button" variant="ghost" size="sm" icon="trash" disabled={disabled} onClick={()=>{const next={...d.quantities};delete next[id];update(next);}}>حذف</Button>
      </div>;
    })}
    {available.length ? <div className="flex items-end gap-2">
      <div className="flex-1"><SelectMenu label="افزودن قلم مصرفی" value={addId} disabled={disabled}
        onChange={setAddId} options={[{value:"",label:"انتخاب قلم"},...available.map(i=>({value:i.item_id,label:i.item_name}))]}/></div>
      <Button type="button" variant="ghost" size="sm" icon="plus" disabled={disabled||!available.some(i=>i.item_id===addId)||Object.keys(d.quantities).length>=40} onClick={()=>{
        const item=available.find(i=>i.item_id===addId);if(!item)return;
        update({...d.quantities,[item.item_id]:10**item.quantity_scale});setAddId("");
      }}>افزودن</Button>
    </div>:null}
    <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={()=>onChange(defaults(catalog))}>بازیابی پیشنهاد مدیر</Button>
  </section>;
}
