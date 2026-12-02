"use client";
import { useDeferredValue, useRef, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { EmptyState } from "@/components/feedback/EmptyState";
import { useSession } from "@/components/session/SessionProvider";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Pagination } from "@/components/ui/Pagination";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { apiJson, buildQuery } from "@/lib/api";
import { formatJalaliFromTehranYmd } from "@/lib/format/jalali";
import { formatCount } from "@/lib/format/numbers";
import { normalizeInputDigits } from "@/lib/format/digits";
import { inventoryLotStatusFa } from "@/lib/format/operational-status";
import { P } from "@/lib/permissions";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { clampOffset } from "@/lib/pagination";
import { formatStockQuantity, parseStockQuantity } from "./inventory-quantity";

import { InventoryCatalogActions, stockUnit, type InventoryItem } from "./InventoryCatalogActions";
import { InventoryMovements } from "./InventoryMovements";
import { ServiceStockRecipes } from "./ServiceStockRecipes";

type Lot = { id:string; item_id:string; item_code:string; item_name:string; lot_code:string; lot_status:string; quantity_on_hand_scaled:string; quantity_scale:number; unit_code:string; expires_on:string|null; expired_by_date:boolean; is_active:boolean; return_origin_id:string|null; returnable_quantity_scaled:string };
type Action = "write-off" | "return" | "quarantine" | "inspect";
type ExpiryAlert = "soon" | "expired";
const LABEL: Record<Action,string> = {"write-off":"خروج از رده","return":"برگشت مصرف یا فروش","quarantine":"قرنطینه","inspect":"بازرسی بسته"};
const STATUS_OPTIONS = [{value:"ALL",label:"همه وضعیت‌ها"},{value:"AVAILABLE",label:"قابل استفاده"},{value:"QUARANTINE",label:"قرنطینه"},{value:"EXPIRED",label:"منقضی"},{value:"RECALLED",label:"فراخوان‌شده"}];
const PAGE_SIZE = 25;
const EXPIRY_WINDOWS = ["7", "30", "60", "90"].map(value => ({ value, label: `${value} روز` }));
function effectiveStatus(lot: Lot) { return lot.lot_status === "AVAILABLE" && lot.expired_by_date ? "EXPIRED" : lot.lot_status; }

export function InventoryWorkspace({ refresh: externalRefresh }: {refresh:number}) {
  const { can,status } = useSession();
  const allowed = can(P.inventoryView)||can(P.inventoryAdjust);
  const [refresh,setRefresh] = useState(0);
  const items = useApiQuery<{items:InventoryItem[]}>(allowed && status==="ready"?"/api/v1/ops/inventory/items":null,"بارگذاری اقلام ناموفق بود",externalRefresh+refresh);
  const [movementItem, setMovementItem] = useState<InventoryItem|null>(null);
  const [search, setSearch] = useState("");
  const [itemFilter, setItemFilter] = useState("");
  const [lotFilter, setLotFilter] = useState("ALL");
  const [expiryAlert, setExpiryAlert] = useState<ExpiryAlert>();
  const [expiryDays, setExpiryDays] = useState("30");
  const [offset, setOffset] = useState(0);
  const query = useDeferredValue(search.trim());
  const lots = useApiQuery<{ items: Lot[]; total: number; totals_by_status: Record<string, number>; expiry_alerts: Record<ExpiryAlert, number> }>(
    allowed && status === "ready" ? "/api/v1/ops/inventory/lots" + buildQuery({
      q: query, item_id: itemFilter, status: lotFilter === "ALL" ? undefined : lotFilter,
      expiry_alert: expiryAlert, expiry_days: expiryDays, limit: PAGE_SIZE, offset,
    }) : null, "بارگذاری بسته‌ها ناموفق بود", externalRefresh + refresh,
  );
  const [inspection, setInspection] = useState("DISCARD");
  const [disposition, setDisposition] = useState("REUSABLE");
  const [selected,setSelected] = useState<{lot:Lot;action:Action}|null>(null);
  const [quantity,setQuantity] = useState("1");
  const [reason,setReason] = useState("");
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState<string|null>(null);
  const [error,setError] = useState<string|null>(null);
  const lock=useRef(false);
  const intent=useIdempotencyKey();
  const dataReady=!!lots.data && !!items.data && !lots.error && !items.error && !lots.loading && !items.loading && !lots.refreshing && !items.refreshing;
  const rows = lots.data?.items ?? [];
  const reportItem = items.data?.items.find(i=>i.id===itemFilter);
  const total = lots.data?.total ?? 0;
  const safeOffset = clampOffset(total, PAGE_SIZE, offset);
  if (dataReady && offset !== safeOffset) setOffset(safeOffset);
  const lowStock = items.data?.items.filter(item => item.low_stock) ?? [];
  const totals = lots.data?.totals_by_status;
  const expiryCounts = lots.data?.expiry_alerts;
  const selectedLot=lots.data?.items.find(lot=>lot.id===selected?.lot.id);
  const amount=selectedLot ? parseStockQuantity(quantity,selectedLot.quantity_scale):null;
  const max=selectedLot ? (selected?.action==="return"?selectedLot.returnable_quantity_scaled:selectedLot.quantity_on_hand_scaled):"0";
  const maxValid=/^\d+$/.test(max);
  const validQuantity=(selected?.action==="quarantine" || selected?.action==="inspect") || (!!amount && maxValid && BigInt(amount)<=BigInt(max));
  const eligible = !!selectedLot && selectedLot.is_active && (selected?.action === "return"
    ? !!selectedLot.return_origin_id && selectedLot.return_origin_id === selected.lot.return_origin_id
      && (disposition !== "REUSABLE" || effectiveStatus(selectedLot) === "AVAILABLE")
    : selected?.action === "inspect" ? selectedLot.lot_status === "QUARANTINE"
      && (inspection !== "RELEASE" || !selectedLot.expired_by_date) : selectedLot.lot_status === "AVAILABLE");
  if(!allowed) return null;

  function filterExpiry(next: ExpiryAlert) {
    setExpiryAlert(current => current === next ? undefined : next);
    setLotFilter("ALL");
    setOffset(0);
  }

  function open(lot:Lot,action:Action) {
    if(!dataReady || !can(P.inventoryAdjust) || busy) return;
    const available=action==="return"?lot.returnable_quantity_scaled:lot.quantity_on_hand_scaled;
    setSelected({lot,action});
    setInspection("DISCARD");
    setDisposition(effectiveStatus(lot) === "AVAILABLE" ? "REUSABLE" : "QUARANTINE");
    const one=BigInt(10**lot.quantity_scale);
    setQuantity(/^\d+$/.test(available) && BigInt(available)<one?formatStockQuantity(available,lot.quantity_scale).replace(/,/g,""):"1");
    setReason("");setError(null);setMessage(null);
  }
  async function submit() {
    if(!selected || !selectedLot || !eligible || !validQuantity || !reason.trim() || !dataReady || lock.current || !can(P.inventoryAdjust)) return;
    const body={item_id:selectedLot.item_id,lot_id:selectedLot.id,reason_code:reason.trim(),...((selected.action==="quarantine" || selected.action==="inspect")?{}:{quantity:amount}),...(selected.action==="return"?{original_movement_id:selectedLot.return_origin_id,disposition}:{}),...(selected.action==="inspect"?{disposition:inspection}:{})};
    lock.current=true;setBusy(true);setError(null);
    let key:string;
    try{key=intent.keyFor({action:selected.action,body});}catch{lock.current=false;setBusy(false);setError("شناسه یکتای عملیات ساخته نشد.");return;}
    const result=await apiJson<{id:string}>(`/api/v1/ops/inventory/${selected.action}`,{method:"POST",body,idempotencyKey:key,fallbackMessage:"ثبت عملیات انبار ناموفق بود"});
    lock.current=false;setBusy(false);
    if(!result.ok){setError(result.message);return;}
    intent.reset();setMessage(LABEL[selected.action]+" ثبت شد.");setSelected(null);setRefresh(v=>v+1);
  }
  return <section data-testid="ops-inventory" className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="ds-section-title">انبار و موجودی</h2>
      <div className="flex flex-wrap gap-2">
        {can(P.inventoryAdjust) ? <InventoryCatalogActions items={items.data?.items ?? []} disabled={!dataReady || busy}
          onSaved={feedback => { setMessage(feedback); setRefresh(value => value + 1); }} /> : null}
        {can(P.inventoryAdjust) && can(P.servicesManage) ? <ServiceStockRecipes items={items.data?.items ?? []}
          disabled={!dataReady || busy} /> : null}
        <Button size="sm" variant="ghost" icon="refresh" disabled={busy || items.refreshing || lots.refreshing}
          onClick={() => setRefresh(value => value + 1)}>به‌روزرسانی</Button>
      </div>
    </div>
    {items.error?<Alert>{items.error.message}</Alert>:null}{lots.error?<Alert>{lots.error.message}</Alert>:null}
    {items.loading||lots.loading||items.refreshing||lots.refreshing?<p role="status" className="ds-hint">در حال دریافت موجودی…</p>:null}
    {message?<Alert tone="ok" testId="inventory-action-success">{message}</Alert>:null}
    {error&&!selected?<Alert testId="inventory-action-error">{error}</Alert>:null}
    {items.data&&!items.error?<div className="ds-card grid grid-cols-2 gap-3 p-4 sm:grid-cols-4" data-testid="inventory-summary">
      {[["اقلام",items.data.items.length],["اقلام با کمبود موجودی",lowStock.length],["بسته‌های منقضی",totals ? totals.EXPIRED ?? 0 : undefined],["بسته‌های قرنطینه",totals ? totals.QUARANTINE ?? 0 : undefined]].map(([label,count])=><div key={String(label)}><p className="ds-hint">{label}</p><p className="text-xl font-semibold tabular-nums">{typeof count==="number"?formatCount(count):"—"}</p></div>)}
    </div>:null}
    {lowStock.length ? <details className="ds-card p-4" data-testid="inventory-low-stock">
      <summary className="cursor-pointer font-medium">هشدار کمبود موجودی ({formatCount(lowStock.length)})</summary>
      <ul className="mt-3 divide-y divide-[var(--ds-border)]">
        {lowStock.map(item => <li key={item.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
          <span>{item.item_name} · {item.item_code}</span>
          <span className="tabular-nums">{formatStockQuantity(item.quantity_on_hand_scaled, item.quantity_scale)} {stockUnit(item.unit_code)}
            {item.low_stock_threshold_scaled ? " · حد هشدار " + formatStockQuantity(item.low_stock_threshold_scaled, item.quantity_scale) : ""}
          </span>
        </li>)}
      </ul>
    </details> : null}
    <section id="inventory-expiry-alerts" className="ds-card flex flex-wrap items-end gap-3 p-4" aria-label="هشدار انقضای موجودی" data-testid="inventory-expiry-alerts">
      <SelectMenu label="بازهٔ هشدار انقضا" value={expiryDays} options={EXPIRY_WINDOWS}
        onChange={value => { setExpiryDays(value); setOffset(0); }} testId="inventory-expiry-window" />
      <Button variant="warning" aria-pressed={expiryAlert === "soon"} onClick={() => filterExpiry("soon")} data-testid="inventory-expiry-soon">
        نزدیک به انقضا <span className="tabular-nums">{expiryCounts ? formatCount(expiryCounts.soon) : "—"}</span>
      </Button>
      <Button variant="danger" aria-pressed={expiryAlert === "expired"} onClick={() => filterExpiry("expired")} data-testid="inventory-expiry-expired">
        منقضی با موجودی <span className="tabular-nums">{expiryCounts ? formatCount(expiryCounts.expired) : "—"}</span>
      </Button>
    </section>
    <div className="ds-card grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4 items-end">
      <label className="text-sm">جستجوی کالا یا بسته<input className="ds-input mt-1" value={search} onChange={e=>{setSearch(e.target.value);setOffset(0);}} placeholder="نام یا کد" data-testid="inventory-search"/></label>
      <SelectMenu label="کالا" value={itemFilter} options={[{value:"",label:"همه اقلام"},...(items.data?.items??[]).map(i=>({value:i.id,label:i.item_name+" · "+formatStockQuantity(i.quantity_on_hand_scaled,i.quantity_scale)+" "+stockUnit(i.unit_code)}))]} onChange={v=>{setItemFilter(v);setOffset(0);}} testId="inventory-item-filter"/>
      <SelectMenu label="وضعیت بسته" value={lotFilter} options={STATUS_OPTIONS} onChange={v=>{setLotFilter(v);setExpiryAlert(undefined);setOffset(0);}} testId="inventory-status-filter"/>
      <Button variant="cancel" icon="close" onClick={()=>{setSearch("");setItemFilter("");setLotFilter("ALL");setExpiryAlert(undefined);setOffset(0);}}>پاک کردن</Button>
    </div>
    {reportItem ? <Button variant="subtle" size="sm" onClick={()=>setMovementItem(reportItem)}>گردش کالای انتخابی</Button> : null}
    {movementItem ? <InventoryMovements key={movementItem.id} item={movementItem} onClose={()=>setMovementItem(null)}/> : null}
    {lots.data&&!lots.error?<p className="ds-hint tabular-nums" data-testid="inventory-total">تعداد بسته‌ها: {formatCount(total)}</p>:null}
    {dataReady&&rows.length===0?<EmptyState title="بسته‌ای یافت نشد" description="فیلتر یا عبارت جستجو را تغییر دهید."/>:null}
    <ul className="space-y-2" data-testid="ops-lots">{!lots.error?rows.map(lot=><li className="ds-card grid gap-3 p-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center" key={lot.id} data-testid="inventory-lot">
      <div className="min-w-0 space-y-1"><div className="flex flex-wrap gap-2 items-center"><strong className="break-words">{lot.item_name}</strong><StatusBadge tone={effectiveStatus(lot)==="AVAILABLE"?"ok":effectiveStatus(lot)==="QUARANTINE"?"warn":"danger"}>{inventoryLotStatusFa(effectiveStatus(lot))}</StatusBadge>{!lot.is_active?<StatusBadge tone="neutral">کالای غیرفعال</StatusBadge>:null}</div>
      <p className="ds-hint break-words">{lot.item_code} · {lot.lot_code}</p><p className="text-sm tabular-nums">موجودی بسته: <strong>{formatStockQuantity(lot.quantity_on_hand_scaled,lot.quantity_scale)}</strong> {stockUnit(lot.unit_code)} · {lot.expires_on?"انقضا "+formatJalaliFromTehranYmd(lot.expires_on):"بدون انقضا"}</p>
      {lot.return_origin_id?<p className="ds-hint">قابل برگشت از آخرین مصرف یا فروش: {formatStockQuantity(lot.returnable_quantity_scaled,lot.quantity_scale)} {stockUnit(lot.unit_code)}</p>:null}</div>
      {can(P.inventoryAdjust)&&lot.is_active ?<div className="flex flex-wrap gap-2">
        {lot.lot_status==="AVAILABLE" && /^\d+$/.test(lot.quantity_on_hand_scaled)&&BigInt(lot.quantity_on_hand_scaled)>BigInt(0)?<Button size="sm" variant="danger" disabled={!dataReady||busy} onClick={()=>open(lot,"write-off")} data-testid="lot-write-off">خروج از رده</Button>:null}
        {lot.lot_status==="QUARANTINE" && BigInt(lot.quantity_on_hand_scaled)>BigInt(0) ? <Button size="sm" variant="warning" disabled={!dataReady||busy} onClick={()=>open(lot,"inspect")} data-testid="lot-inspect">بازرسی</Button> : null}
        {lot.return_origin_id?<Button size="sm" variant="subtle" disabled={!dataReady||busy} onClick={()=>open(lot,"return")} data-testid="lot-return">برگشت مصرف / فروش</Button>:null}
        {lot.lot_status==="AVAILABLE" ? <Button size="sm" variant="warning" disabled={!dataReady||busy} onClick={()=>open(lot,"quarantine")} data-testid="lot-quarantine">قرنطینه</Button> : null}
      </div>:null}</li>):null}</ul>
    {lots.data&&!lots.error&&total>0?<Pagination total={total} limit={PAGE_SIZE} offset={safeOffset} onOffsetChange={setOffset}/>:null}
    <Dialog open={selected!==null} title={selected?LABEL[selected.action]:"عملیات انبار"} onClose={()=>{if(!busy)setSelected(null);}} testId="inventory-operation-dialog" footer={<><Button variant="cancel" disabled={busy} onClick={()=>setSelected(null)}>انصراف</Button><Button variant={selected?.action==="return" || (selected?.action==="inspect" && inspection==="RELEASE")?"primary":"danger-solid"} loading={busy} disabled={!eligible||!validQuantity||!reason.trim()||!dataReady} onClick={()=>void submit()} data-testid="inventory-operation-confirm">ثبت عملیات</Button></>}>
      <div className="space-y-3"><p className="font-medium">{selectedLot?.item_name} · {selectedLot?.lot_code}</p>
        {selected?.action==="inspect" ? <SelectMenu label="نتیجه بازرسی تمام موجودی بسته" value={inspection} onChange={setInspection} disabled={busy}
          options={[{value:"DISCARD",label:"خروج از رده"}, ...(selectedLot?.expired_by_date ? [] : [{value:"RELEASE",label:"قابل استفاده و رفع قرنطینه"}])]} testId="inventory-inspection" />
        : selected?.action==="quarantine"?<p className="ds-hint">تمام موجودی این بسته از موجودی قابل استفاده خارج می‌شود. تعداد فیزیکی آن حذف نمی‌شود.</p>:<label className="block text-sm">مقدار ({selectedLot?.unit_code})<input className="ds-input mt-1" dir="ltr" inputMode="decimal" value={quantity} disabled={busy} onChange={e=>setQuantity(normalizeInputDigits(e.target.value).replace(/٫/g,"."))} data-testid="inventory-operation-quantity"/><span className="ds-hint">حداکثر: {selectedLot?formatStockQuantity(max,selectedLot.quantity_scale):"—"}</span></label>}
        {selected?.action === "return" ? <SelectMenu label="سرنوشت کالای برگشتی" value={disposition}
          onChange={setDisposition} disabled={busy} options={[
            ...(selectedLot && effectiveStatus(selectedLot) === "AVAILABLE" ? [{ value: "REUSABLE", label: "قابل استفاده" }] : []),
            { value: "QUARANTINE", label: "قرنطینه برای بررسی" },
            { value: "WRITE_OFF", label: "بازگشت و خروج از رده" },
          ]} testId="inventory-return-disposition" /> : null}
        <label className="block text-sm">دلیل عملیات (الزامی)<input className="ds-input mt-1" value={reason} maxLength={64} disabled={busy} onChange={e=>setReason(e.target.value)} data-testid="inventory-operation-reason"/></label>
        {!validQuantity?<p className="ds-hint">مقدار مثبت، با دقت مجاز کالا و حداکثر برابر مقدار قابل عملیات وارد کنید.</p>:null}
        {!eligible?<Alert>وضعیت بسته تغییر کرده است؛ اطلاعات را دوباره بررسی کنید.</Alert>:null}
        {error?<Alert testId="inventory-action-error">{error}</Alert>:null}
      </div>
    </Dialog>
  </section>;
}
