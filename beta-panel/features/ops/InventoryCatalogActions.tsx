"use client";

import { useRef, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { JalaliDateField } from "@/components/forms/jalali/JalaliDateField";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { apiJson } from "@/lib/api";
import { tehranTodayYmd } from "@/lib/client";
import { normalizeInputDigits } from "@/lib/format/digits";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { formatStockQuantity, parseStockQuantity, parseStockThreshold } from "./inventory-quantity";

export type InventoryItem = {
  id: string;
  item_code: string;
  aggregate_version: number;
  item_name: string;
  quantity_on_hand_scaled: string;
  low_stock_threshold_scaled: string | null;
  low_stock: boolean;
  unit_code: string;
  quantity_scale: number;
  is_active: boolean;
  is_lot_tracked: boolean;
  requires_expiry: boolean;
};

const UNITS = [
  { value: "EA", label: "عدد" }, { value: "PACK", label: "بسته" },
  { value: "ML", label: "میلی‌لیتر" }, { value: "G", label: "گرم" },
  { value: "KG", label: "کیلوگرم" }, { value: "L", label: "لیتر" },
  { value: "M", label: "متر" },
];
const TRACKING = [
  { value: "none", label: "بدون ردیابی بسته" },
  { value: "lot", label: "ردیابی بسته" },
  { value: "expiry", label: "ردیابی بسته با انقضای الزامی" },
];

export function stockUnit(code: string): string {
  return UNITS.find(unit => unit.value === code)?.label ?? code;
}

type Mode = "item" | "receipt" | "threshold" | "edit";
const TITLE: Record<Mode, string> = { item: "تعریف کالا", receipt: "ورود کالا", threshold: "حد هشدار کالا", edit: "ویرایش کالا" };
const SUCCESS: Record<Mode, string> = { item: "کالا تعریف شد.", receipt: "ورود کالا ثبت شد.", threshold: "حد هشدار ذخیره شد.", edit: "تغییر کالا ثبت شد." };

type Props = { items: InventoryItem[]; disabled: boolean; onSaved: (message: string) => void };

export function InventoryCatalogActions({ items, disabled, onSaved }: Props) {
  const [mode, setMode] = useState<Mode | null>(null);
  const [itemId, setItemId] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [unit, setUnit] = useState("EA");
  const [scale, setScale] = useState(0);
  const [tracking, setTracking] = useState("none");
  const [lot, setLot] = useState("");
  const [expiry, setExpiry] = useState("");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const intent = useIdempotencyKey();

  const active = items.filter(item => item.is_active);
  const choices = mode === "edit" ? items : active;
  const selected = choices.find(item => item.id === itemId);
  const amount = selected ? parseStockQuantity(quantity, selected.quantity_scale) : null;
  const threshold = parseStockThreshold(quantity, selected?.quantity_scale ?? 0);
  const valid = mode === "item"
    ? /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(code.trim()) && !!name.trim()
    : !!selected && (mode === "edit" ? !!name.trim() && !!reason.trim() : mode === "threshold" ? quantity.trim() === "" || threshold !== null
      : amount !== null && !!reason.trim() && (!selected.is_lot_tracked || !!lot.trim())
          && (!selected.requires_expiry || !!expiry));

  function open(next: Mode) {
    setMode(next);
    setItemId("");
    setName("");
    setCode("");
    setUnit("EA");
    setScale(0);
    setTracking("none");
    setLot("");
    setExpiry("");
    setQuantity("");
    setReason("");
    setError("");
  }

  function selectItem(id: string) {
    setItemId(id);
    const item = choices.find(candidate => candidate.id === id);
    setName(item?.item_name ?? "");
    setEnabled(item?.is_active ?? true);
    const current = item?.low_stock_threshold_scaled;
    setQuantity(mode === "threshold" && item && current !== undefined && current !== null
      ? formatStockQuantity(current, item.quantity_scale).replace(/,/g, "") : "");
    setLot("");
    setExpiry("");
  }

  async function submit() {
    if (!mode || !valid || pending.current || disabled) return;
    const endpoint = mode === "receipt" ? "receipts" : mode === "threshold" ? `items/${itemId}/threshold` : mode === "edit" ? `items/${itemId}/update` : "items";
    const body = mode === "item"
      ? { item_name: name.trim(), item_code: code.trim().toUpperCase(), unit_code: unit, quantity_scale: scale,
          is_lot_tracked: tracking !== "none", requires_expiry: tracking === "expiry" }
      : mode === "receipt"
        ? { item_id: itemId, lot_code: lot.trim() || null, expires_on: expiry || null, quantity: amount, reason_code: reason.trim() }
        : mode === "edit" ? { item_name: name.trim(), is_active: enabled, expected_version: selected?.aggregate_version, reason_code: reason.trim() }
        : { low_stock_threshold_scaled: threshold };
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await apiJson(`/api/v1/ops/inventory/${endpoint}`, {
        method: "POST", body, idempotencyKey: intent.keyFor({ endpoint, body }),
        fallbackMessage: "ثبت عملیات انبار ناموفق بود",
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      intent.reset();
      onSaved(SUCCESS[mode]);
      setMode(null);
    } catch {
      setError("ثبت عملیات انبار ناموفق بود. دوباره تلاش کنید.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" icon="plus" onClick={() => open("receipt")} disabled={disabled || active.length === 0} data-testid="inventory-receive-open">ورود کالا</Button>
      <Button size="sm" variant="subtle" onClick={() => open("item")} disabled={disabled} data-testid="inventory-create-open">تعریف کالا</Button>
      <Button size="sm" variant="subtle" onClick={() => open("edit")} disabled={disabled || items.length === 0} data-testid="inventory-edit-open">ویرایش کالا</Button>
      <Button size="sm" variant="ghost" onClick={() => open("threshold")} disabled={disabled || active.length === 0} data-testid="inventory-threshold-open">حد هشدار</Button>
    </div>
    <Dialog open={mode !== null} onClose={() => { if (!busy) setMode(null); }} title={mode ? TITLE[mode] : "انبار"}
      testId="inventory-catalog-dialog" footer={<>
        <Button variant="cancel" disabled={busy} onClick={() => setMode(null)}>انصراف</Button>
        <Button loading={busy} disabled={!valid || disabled} onClick={() => void submit()} data-testid="inventory-catalog-submit">ثبت</Button>
      </>}>
      <div className="grid gap-3 sm:grid-cols-2">
        {mode === "item" ? <>
          <label className="text-sm">نام کالا<input className="ds-input mt-1" value={name} onChange={event => setName(event.target.value)} maxLength={200} disabled={busy} data-testid="inventory-catalog-name" /></label>
          <label className="text-sm">کد کالا<input className="ds-input mt-1" dir="ltr" value={code} onChange={event => setCode(normalizeInputDigits(event.target.value))} maxLength={64} disabled={busy} data-testid="inventory-catalog-code" /></label>
          <SelectMenu label="واحد" options={UNITS} value={unit} onChange={setUnit} disabled={busy} testId="inventory-catalog-unit" />
          <SelectMenu label="رقم اعشار" options={Array.from({ length: 7 }, (_, index) => ({ value: String(index), label: String(index) }))}
            value={String(scale)} onChange={value => setScale(Number(value))} disabled={busy} testId="inventory-catalog-scale" />
          <SelectMenu label="ردیابی بسته" options={TRACKING} value={tracking} onChange={setTracking}
            disabled={busy} testId="inventory-catalog-tracking" className="sm:col-span-2" />
        </> : <>
          <SelectMenu label="کالا" options={choices.map(item => ({ value: item.id, label: item.item_name + " · " + item.item_code }))}
            value={itemId} onChange={selectItem} searchable disabled={busy} testId="inventory-catalog-item" className="sm:col-span-2" />
          {mode === "edit" && selected ? <>
            <label className="text-sm">نام کالا<input className="ds-input mt-1" value={name} onChange={event => setName(event.target.value)} maxLength={200} disabled={busy} data-testid="inventory-edit-name" /></label>
            <SelectMenu label="وضعیت کالا" options={[{value:"active",label:"فعال"},{value:"inactive",label:"غیرفعال"}]} value={enabled ? "active" : "inactive"} onChange={value => setEnabled(value === "active")} disabled={busy} />
            <label className="text-sm sm:col-span-2">دلیل تغییر<input className="ds-input mt-1" value={reason} onChange={event => setReason(event.target.value)} maxLength={64} disabled={busy} /></label>
            {enabled ? null : <p className="ds-hint sm:col-span-2">برای غیرفعال‌سازی، ابتدا موجودی بسته‌ها و دستور مصرف فعال کالا را تعیین تکلیف کنید.</p>}
          </> : null}
          {selected && mode !== "edit" ? <label className="text-sm">{mode === "threshold" ? "حد هشدار" : "مقدار ورودی"} ({stockUnit(selected.unit_code)})
            <input className="ds-input mt-1" dir="ltr" inputMode="decimal" value={quantity}
              onChange={event => setQuantity(normalizeInputDigits(event.target.value).replace(/٫/g, "."))}
              disabled={busy} data-testid="inventory-catalog-quantity" />
            {mode === "threshold" ? <span className="ds-hint">برای هشدار فقط هنگام اتمام موجودی، این فیلد را خالی بگذارید.</span> : null}
          </label> : null}
          {mode === "receipt" && selected ? <>
            {selected.is_lot_tracked ? <>
              <label className="text-sm">کد بسته<input className="ds-input mt-1" value={lot} maxLength={64} disabled={busy}
                onChange={event => setLot(event.target.value)} data-testid="inventory-catalog-lot" /></label>
              <JalaliDateField label={selected.requires_expiry ? "تاریخ انقضا (الزامی)" : "تاریخ انقضا"}
                value={expiry} onChange={setExpiry} min={tehranTodayYmd()} disabled={busy} testId="inventory-catalog-expiry" />
            </> : null}
            <label className="text-sm">علت یا مرجع ورود<input className="ds-input mt-1" value={reason} maxLength={64} disabled={busy}
              onChange={event => setReason(event.target.value)} data-testid="inventory-catalog-reason" /></label>
          </> : null}
        </>}
        {error ? <div className="sm:col-span-2"><Alert>{error}</Alert></div> : null}
      </div>
    </Dialog>
  </>;
}
