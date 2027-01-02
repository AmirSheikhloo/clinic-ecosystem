"use client";
import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { formatJalaliDateTime } from "@/lib/format/jalali";
import { useApiQuery } from "@/lib/use-api-query";
import { formatStockQuantity } from "./inventory-quantity";
import type { InventoryItem } from "./InventoryCatalogActions";

const MOVEMENT_LABEL: Record<string,string> = {
  PURCHASE_RECEIPT:"ورود", SERVICE_CONSUMPTION:"مصرف خدمت", SALE:"فروش",
  RETURN:"برگشت", WRITE_OFF:"خروج از رده", TRANSFER_IN:"انتقال ورودی",
  TRANSFER_OUT:"انتقال خروجی", ADJUSTMENT:"تعدیل",
};
type Movement = {id:string;lot_code:string;movement_kind:string;quantity_delta:string;
  quantity_scale:number;reason_code:string;occurred_at_utc:string};

export function InventoryMovements({item,onClose}: {item:InventoryItem;onClose:()=>void}) {
  const [offset,setOffset] = useState(0);
  const query = useApiQuery<{items:Movement[];has_more:boolean}>(
    `/api/v1/ops/inventory/items/${item.id}/movements?offset=${offset}`, "بارگذاری گردش کالا ناموفق بود");
  return <Dialog open title={"گردش " + item.item_name} onClose={onClose} testId="inventory-movements" footer={<>
    <Button variant="subtle" disabled={offset===0||query.loading} onClick={()=>setOffset(v=>v-25)}>قبلی</Button>
    <Button variant="subtle" disabled={!query.data?.has_more||query.loading} onClick={()=>setOffset(v=>v+25)}>بعدی</Button>
  </>}>
    {query.error ? <Alert>{query.error.message}</Alert> : null}
    {query.loading ? <p role="status">در حال دریافت گردش…</p> : null}
    {query.data?.items.length === 0 ? <p className="ds-hint">گردشی برای کالا ثبت نشده است.</p> : null}
    <ul className="divide-y divide-[var(--ds-border)]">
      {query.data?.items.map(r=><li className="py-2" key={r.id}>
        <div className="flex flex-wrap justify-between gap-2"><strong>{MOVEMENT_LABEL[r.movement_kind] ?? "گردش"}</strong>
          <span dir="ltr" className="tabular-nums">{r.quantity_delta.startsWith("-")?"-":"+"}{formatStockQuantity(r.quantity_delta.replace(/^-/,""),r.quantity_scale)}</span>
        </div><p className="ds-hint">{formatJalaliDateTime(r.occurred_at_utc)} · {r.lot_code} · {r.reason_code}</p>
      </li>)}
    </ul>
  </Dialog>;
}
