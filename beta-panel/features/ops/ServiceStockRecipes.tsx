"use client";

import { useRef, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { apiJson } from "@/lib/api";
import { normalizeInputDigits } from "@/lib/format/digits";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { stockUnit, type InventoryItem } from "./InventoryCatalogActions";
import { formatStockQuantity, parseStockQuantity } from "./inventory-quantity";

type Line = { itemId: string; quantity: string };
type Recipe = { items: { item_id: string; quantity: string; bom_version: string }[] };
type CatalogService = { id: string; service_name: string; is_active?: boolean };

export function ServiceStockRecipes({ items, disabled }: { items: InventoryItem[]; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [service, setService] = useState("");
  const [addId, setAddId] = useState("");
  const [draft, setDraft] = useState<Line[] | null>(null);
  const [expectedVersion, setExpectedVersion] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const pending = useRef(false);
  const intent = useIdempotencyKey();
  const catalog = useApiQuery<{ items?: CatalogService[] } | CatalogService[]>(open ? "/api/v1/catalog/services" : null, "بارگذاری خدمات ناموفق بود");
  const path = service ? `/api/v1/ops/inventory/services/${service}/bom` : null;
  const recipe = useApiQuery<Recipe>(open ? path : null, "بارگذاری اقلام مصرفی ناموفق بود");
  const serviceOptions = (Array.isArray(catalog.data) ? catalog.data : catalog.data?.items ?? [])
    .filter(row => row.is_active !== false).map(row => ({ value: row.id, label: row.service_name }));
  const itemsById = new Map(items.map(item => [item.id, item]));
  const lines = draft ?? (recipe.data?.items ?? []).map(row => ({
    itemId: row.item_id,
    quantity: formatStockQuantity(row.quantity, itemsById.get(row.item_id)?.quantity_scale ?? 0).replace(/,/g, ""),
  }));
  const choices = items.filter(item => item.is_active && !lines.some(line => line.itemId === item.id));
  const parsed = lines.map(line => {
    const item = itemsById.get(line.itemId);
    return { item_id: line.itemId, quantity: item?.is_active ? parseStockQuantity(line.quantity, item.quantity_scale) : null };
  });
  const ready = !!recipe.data && !recipe.refreshing && !recipe.error;
  const canSave = ready && draft !== null && parsed.every(line => line.quantity !== null);

  function edit(next: Line[]) {
    if (draft === null) setExpectedVersion(recipe.data?.items[0]?.bom_version ?? null);
    setDraft(next);
    setSaved(false);
  }

  function selectService(value: string) {
    setService(value);
    setAddId("");
    setDraft(null);
    setExpectedVersion(null);
    setError("");
    setSaved(false);
  }

  async function submit() {
    if (!path || !canSave || pending.current || disabled) return;
    const body = { items: parsed, expected_bom_version: expectedVersion };
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await apiJson(path, {
        method: "POST", body, idempotencyKey: intent.keyFor({ path, body }),
        fallbackMessage: "ثبت اقلام مصرفی ناموفق بود",
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      intent.reset();
      setSaved(true);
      setDraft(null);
      recipe.reload();
    } catch {
      setError("ثبت اقلام مصرفی ناموفق بود. دوباره تلاش کنید.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <>
    <Button size="sm" variant="subtle" disabled={disabled} onClick={() => { selectService(""); setOpen(true); }}
      data-testid="inventory-recipes-open">مصرف خودکار خدمات</Button>
    <Dialog open={open} onClose={() => { if (!busy) setOpen(false); }} title="اقلام مصرفی خدمات"
      description="مقدار هر کالا هنگام ثبت انجام خدمت از موجودی قابل استفاده کسر می‌شود."
      testId="inventory-recipes-dialog" footer={<>
        <Button variant="cancel" disabled={busy} onClick={() => setOpen(false)}>بستن</Button>
        <Button disabled={!canSave || disabled} loading={busy} onClick={() => void submit()}
          data-testid="inventory-recipes-submit">ذخیره اقلام</Button>
      </>}>
      <div className="space-y-3">
        <SelectMenu label="خدمت" value={service} options={serviceOptions} onChange={selectService}
          searchable disabled={busy || catalog.loading} testId="inventory-recipes-service" />
        {catalog.error ? <Alert>{catalog.error.message}</Alert> : null}
        {recipe.error ? <Alert>{recipe.error.message} <Button size="sm" variant="ghost" onClick={recipe.reload}>تلاش دوباره</Button></Alert> : null}
        {recipe.loading || recipe.refreshing ? <p className="ds-hint" role="status">در حال دریافت اقلام مصرفی…</p> : null}
        {error ? <Alert>{error}</Alert> : null}
        {saved ? <Alert tone="ok" testId="inventory-recipes-success">اقلام مصرفی ذخیره شد.</Alert> : null}
        {ready ? <>
          {lines.length ? <ul className="divide-y divide-[var(--ds-border)]">
            {lines.map(line => {
              const item = itemsById.get(line.itemId);
              return <li key={line.itemId} className="grid items-end gap-2 py-2 sm:grid-cols-[minmax(0,1fr)_8rem_auto]">
                <p className="self-center break-words text-sm font-medium">{item?.item_name ?? line.itemId}</p>
                <label className="text-sm">مقدار ({item ? stockUnit(item.unit_code) : "—"})
                  <input className="ds-input mt-1" dir="ltr" inputMode="decimal" value={line.quantity} disabled={busy}
                    onChange={event => edit(lines.map(row => row.itemId === line.itemId
                      ? { ...row, quantity: normalizeInputDigits(event.target.value).replace(/٫/g, ".") } : row))}
                    data-testid="inventory-recipe-quantity" />
                </label>
                <Button variant="danger" disabled={busy} onClick={() => edit(lines.filter(row => row.itemId !== line.itemId))}>حذف</Button>
              </li>;
            })}
          </ul> : <p className="ds-hint">برای این خدمت کالای مصرفی تعریف نشده است.</p>}
          <div className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
            <SelectMenu label="کالا" value={addId} options={choices.map(item => ({ value: item.id, label: item.item_name + " · " + item.item_code }))}
              onChange={setAddId} searchable disabled={busy || !choices.length || lines.length >= 40} testId="inventory-recipes-item" />
            <Button variant="subtle" icon="plus" disabled={busy || !choices.some(item => item.id === addId) || lines.length >= 40}
              onClick={() => { edit([...lines, { itemId: addId, quantity: "1" }]); setAddId(""); }}
              data-testid="inventory-recipes-add">افزودن کالا</Button>
          </div>
        </> : null}
      </div>
    </Dialog>
  </>;
}
