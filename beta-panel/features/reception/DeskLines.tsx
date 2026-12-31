"use client";
import { Fragment,useState } from "react";
import { ConsumableEditor, stockPlanFromDraft, type StockDraft } from "./ConsumableEditor";
import {toLatinDigits} from "@/lib/format/digits";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { MoneyInput } from "@/components/forms/MoneyInput";
import { SearchableCombobox } from "@/components/forms/SearchableCombobox";
import { tehranLocalToUtcIso, tehranTodayYmd } from "@/lib/tehran";
import { formatToman } from "@/lib/format/money";
import { formatJalaliFromTehranYmd } from "@/lib/format/jalali";
import { useApiQuery } from "@/lib/use-api-query";
import { SessionPlanner } from "./SessionPlanner";
import { CartRowActions } from "./CartRowActions";
import type { DraftServiceLine, SaleProduct } from "./types";

const dateFormatter = new Intl.DateTimeFormat("fa-IR-u-nu-latn", {
  weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Tehran",
});
function visitDate(day: string) {
  const parts = dateFormatter.formatToParts(new Date(tehranLocalToUtcIso(day + "T12:00")));
  const get = (type: string) => parts.find(part => part.type === type)?.value;
  return `${get("weekday")}، ${get("day")} ${get("month")} ${get("year")}`;
}
export function VisitWarning() {
  const [show, setShow] = useState(false);
  const text = "برای این زمان، برنامه حضور درمانگر ثبت نشده است.";
  return (
    <span className="visit-alert-wrap">
      <button
        type="button"
        className="visit-alert"
        aria-label={text}
        onFocus={() => setShow(true)}
        onBlur={() => setShow(false)}
        onClick={() => setShow(true)}
        onMouseEnter={() => setShow(true)}
        onMouseLeave={() => setShow(false)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            setShow(false);
          }
        }}
      >
        <Icon name="alert" size="sm" />
      </button>
      {show && <span role="tooltip">{text}</span>}
    </span>
  );
}
export function Products({
  lines,
  onChange,
  disabled,
}: {
  lines: DraftServiceLine[];
  onChange: (lines: DraftServiceLine[]) => void;
  disabled: boolean;
}) {
  const query = useApiQuery<{ items: SaleProduct[] }>(
    "/api/v1/finance/desk-products",
    "دریافت اقلام قابل فروش ناموفق بود",
  );
  const [id, setId] = useState("");
  const [qty, setQty] = useState(1);
  const item = query.data?.items.find((i) => i.id === id);
  const old = lines.find((l) => l.product?.id === id);
  const limit = Math.max(0, Number(item?.available ?? 0) - (old?.quantity ?? 0));
  const valid =
    !!item &&
    qty > 0 &&
    qty+(old?.quantity??0)<=1000000 &&
    Number.isInteger(qty) &&
    Number.isSafeInteger((qty + (old?.quantity ?? 0)) * item.default_price_irr);
  return (
    <div className="space-y-3">
      {query.error && (
        <p role="alert">
          {query.error.message}{" "}
          <Button variant="ghost" onClick={query.reload}>
            تلاش مجدد
          </Button>
        </p>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <div className="grow min-w-0">
          <SearchableCombobox
            label="قلم انبار"
            placeholder="جستجوی قلم"
            testId="sale-product"
            options={(query.data?.items ?? []).map((i) => ({ value: i.id, label: i.item_name }))}
            value={id}
            onChange={(v) => {
              setId(v);
              setQty(1);
            }}
          />
        </div>
        <div className="grid gap-1">
          <label className="ds-field-label" htmlFor="product-quantity">تعداد</label>
          <div className="product-qty" dir="ltr">
            <button type="button" aria-label="کاهش تعداد قلم" disabled={qty<=1} onClick={()=>setQty(qty-1)}>−</button>
            <input id="product-quantity" onKeyDown={e=>{if(e.key==="ArrowUp"||e.key==="ArrowDown"){e.preventDefault();setQty(Math.max(1,Math.min(1000000,qty+(e.key==="ArrowUp"?1:-1))))}}} inputMode="numeric" value={qty||""} onBlur={()=>setQty(qty||1)}
              onChange={e=>{const raw=toLatinDigits(e.target.value);if(/^\d{0,7}$/.test(raw))setQty(Math.min(1000000,Number(raw)))}}/>
            <button type="button" aria-label="افزایش تعداد قلم" disabled={qty>=1000000} onClick={()=>setQty(qty+1)}>+</button>
          </div>
        </div>
        <Button
          icon="plus"
          disabled={!valid || disabled || !!query.error}
          data-testid="add-product"
          onClick={() => {
            if (!item || !valid) return;
            const quantity = qty + (old?.quantity ?? 0);
            const next = {
              key: old?.key ?? crypto.randomUUID(),
              serviceId: "",
              serviceName: item.item_name,
              resourceIds: [],
              resourceNames: [],
              localStart: "",
              durationMinutes: 0,
              product: item,
              quantity,
              priceIrr: quantity * item.default_price_irr,
              discountIrr: old?.discountIrr,
            };
            onChange(old ? lines.map((row) => (row === old ? next : row)) : [...lines, next]);
            setId("");
            setQty(1);
          }}
        >
          افزودن قلم
        </Button>
      </div>
      {item && (
        <div className="product-info ds-hint">
          {item.tracked!==false && <span>موجودی قابل افزودن <b>{limit}</b></span>}
          <span>قیمت واحد <b>{formatToman(item.default_price_irr)} تومان</b></span>
          {item.tracked!==false&&qty>limit&&<strong role="alert" className="ds-field-error">⚠ تعداد بیش از موجودی انبار است. ثبت با کسری امکان‌پذیر است.</strong>}
        </div>
      )}
      {!query.loading && query.data && !query.data.items.length && <p>قلم قابل فروش تعریف نشده است.</p>}
    </div>
  );
}

function CartStockEditor({line,disabled,onSave}:{
  line:DraftServiceLine;
  disabled:boolean;
  onSave:(line:DraftServiceLine)=>void;
}) {
  const [draft,setDraft]=useState<StockDraft>();
  const catalog=line.stockCatalog;
  const plan=line.stockPlan;
  if(!catalog || !plan || line.appointmentId) return null;
  const updated=draft && stockPlanFromDraft(catalog,draft);
  return <>
    <Button variant="ghost" disabled={disabled} onClick={()=>setDraft({
      version:plan.expected_bom_version,
      quantities:Object.fromEntries(plan.items.map(item=>[item.item_id,item.quantity_scaled])),
    })}>ویرایش اقلام همراه</Button>
    <Dialog open={!!draft} title={line.serviceName} onClose={()=>setDraft(undefined)}
      footer={<Button disabled={disabled||!updated} onClick={()=>{
        if(updated){onSave({...line,stockPlan:updated});setDraft(undefined);}
      }}>ذخیره اقلام همراه</Button>}>
      <ConsumableEditor catalog={catalog} draft={draft} onChange={setDraft} disabled={disabled}/>
    </Dialog>
  </>;
}

export function DeskLines({
  lines,
  onEdit,
  onChange,
  disabled,
  canDiscount,
  departments,
  practitioners,
}: {
  lines: DraftServiceLine[];
  onEdit: (line: DraftServiceLine) => void;
  onChange: (lines: DraftServiceLine[]) => void;
  disabled: boolean;
  canDiscount: boolean;
  departments: Map<string, string>;
  practitioners: Map<string, string>;
}) {
  const [key, setKey] = useState("");
  const [expanded,setExpanded]=useState<string[]>([]);
  const [cut, setCut] = useState(0);
  const row = lines.find((l) => l.key === key);
  const replace = (line: DraftServiceLine) => onChange(lines.map((l) => (l.key === line.key ? line : l)));
  function quantity(line: DraftServiceLine, quantity: number) {
    if (!line.product || quantity < 1 || quantity > 1000000) return;
    const priceIrr = line.product.default_price_irr * quantity;
    if (Number.isSafeInteger(priceIrr))
      replace({ ...line, quantity, priceIrr, discountIrr: Math.min(priceIrr, line.discountIrr ?? 0) });
  }
  return (
    <section className="visit-card desk-lines">
      <header>
        <h2 className="ds-section-title">خدمات و اقلام انتخاب‌شده</h2>
        <span className="desk-cart-count">{lines.length} مورد</span>
      </header>
      {!lines.length ? (
        <div className="py-8 text-center ds-hint">خدمت یا قلم را انتخاب کنید تا به پیش‌فاکتور اضافه شود.</div>
      ) : (
        <div role="table" aria-label="ردیف‌های پذیرش" data-testid="invoice-lines">
          <div role="row" className="desk-line desk-columns">
            {["عنوان", "تاریخ و ساعت", "تعداد", "مبلغ (تومان)", "عملیات"].map((x) => (
              <b role="columnheader" key={x}>
                {x}
              </b>
            ))}
          </div>
          {lines.map((l) => (
            <Fragment key={l.key}><div role="row" className="desk-line" data-testid="invoice-line">
              <div role="cell">
                <strong>
                  {l.serviceName} {l.warning && <VisitWarning />}
                  {!!l.stockPlan?.items.length&&<button className="stock-fold" type="button" aria-label="اقلام همراه خدمت" aria-expanded={expanded.includes(l.key)} onClick={()=>setExpanded(expanded.includes(l.key)?expanded.filter(k=>k!==l.key):[...expanded,l.key])}>⌄</button>}
                </strong>
                <small>
                  {l.product
                    ? "قلم فروشی"
                    : l.resourceIds
                        .map((id) => practitioners.get(id))
                        .filter(Boolean)
                        .join("، ")}{" "}
                  {departments.get(l.departmentId ?? "")}
                </small>
                <small>{l.courseLabel}</small>
                <SessionPlanner
                  line={l}
                  save={replace}
                  disabled={disabled}
                  provider={l.resourceIds.find((id) => practitioners.has(id))}
                  limit={
                    20 -
                    lines.reduce(
                      (n, r) =>
                        n +
                        (r.appointmentId || r.product ? 0 : 1 + (r === l ? 0 : (r.upcoming?.length ?? 0))),
                      0,
                    )
                  }
                />
                {l.upcoming?.map((v) => (
                  <small key={v.key}>
                    {formatJalaliFromTehranYmd(v.localStart.slice(0, 10))} · {v.localStart.slice(11, 16)}
                  </small>
                ))}
                {l.appointmentId && <small>نوبت ثبت‌شده</small>}
              </div>
              <div role="cell">
                {l.localStart ? (
                  <>
                    {visitDate(l.localStart.slice(0, 10))}
                    <small dir="ltr">{l.localStart.slice(11, 16)}</small>
                  </>
                ) : (
                  <>{visitDate(tehranTodayYmd())}</>
                )}
              </div>
              <div role="cell" className="flex items-center gap-1">
                {l.product && l.quantity ? (
                  <>
                    <button
                      type="button"
                      aria-label="افزایش تعداد"
                      disabled={disabled || l.quantity >= 1000000}
                      onClick={() => quantity(l, l.quantity! + 1)}
                    >
                      +
                    </button>
                    <span>{l.quantity}</span>
                    <button
                      type="button"
                      aria-label="کاهش تعداد"
                      disabled={disabled || l.quantity <= 1}
                      onClick={() => quantity(l, l.quantity! - 1)}
                    >
                      −
                    </button>
                  </>
                ) : (
                  "1"
                )}
              </div>

              <div role="cell">
                {l.product&&Number(l.quantity)>1&&<small>هر عدد {formatToman(l.product.default_price_irr)}</small>}
                {l.product&&l.product.tracked!==false&&Number(l.quantity)>Number(l.product.available)&&<small className="ds-field-error">⚠ بیش از موجودی</small>}
                {!!l.discountIrr&&<del>{formatToman(l.priceIrr)}</del>} <b>{formatToman(l.priceIrr - (l.discountIrr ?? 0))}</b>
                {!!l.discountIrr && <small>{formatToman(l.discountIrr)} تومان تخفیف</small>}
              </div>
              <div role="cell" className="flex items-center">
                {canDiscount && (
                  <Button
                    size="sm"
                    variant={l.discountIrr ? "primary" : "ghost"}
                    icon="percent" data-tip="تخفیف ردیف"
                    disabled={disabled}
                    aria-label={"تخفیف " + l.serviceName}
                    data-testid="line-discount"
                    onClick={() => {
                      setKey(l.key);
                      setCut(l.discountIrr ?? 0);
                    }}
                  />
                )}
                <CartRowActions inline
                  label={l.serviceName}
                  disabled={disabled}
                  testId="invoice-line-actions"
                  onEdit={!l.product && !l.appointmentId && !l.upcoming?.length ? () => onEdit(l) : undefined}
                  onRemove={() => onChange(lines.filter((x) => x.key !== l.key))}
                  removeMessage={l.appointmentId ? "حذف از سبد، نوبت ثبت‌شده را لغو نمی‌کند." : undefined}
                />
              </div>
            </div>
            {!!l.stockPlan?.items.length&&<div className="stock-children" data-open={expanded.includes(l.key)} inert={!expanded.includes(l.key)}><div>
              {l.stockPlan.items.map(i=>{const info=l.stockCatalog?.items.find(x=>x.item_id===i.item_id);
               return <div key={i.item_id}><b>{info?.item_name??"قلم مصرفی"}</b><span>{i.quantity_scaled/10**(info?.quantity_scale??0)} {info?.unit_code==="EA"?"عدد":info?.unit_code}</span><small>مصرف خدمت</small></div>})}
              <CartStockEditor line={l} disabled={disabled} onSave={replace}/>
            </div></div>}</Fragment>
          ))}
        </div>
      )}
      <Dialog
        title="تخفیف ردیف" testId="row-discount-dialog"
        open={!!row}
        onClose={() => setKey("")}
        footer={
          <Button
            disabled={disabled}
            onClick={() => {
              if (row) replace({ ...row, discountIrr: cut });
              setKey("");
            }}
          >
            اعمال تخفیف
          </Button>
        }
      >
        {row && (
          <label className="grid gap-4">
            <b>{row.serviceName}</b>
            <span className="visit-balance">مبلغ اولیه {cut?<del>{formatToman(row.priceIrr)}</del>:formatToman(row.priceIrr)} تومان</span>
            تخفیف (تومان)
            <MoneyInput
              autoFocus
              valueIrr={cut || ""}
              maxIrr={row.priceIrr}
              onValueIrrChange={(v) => setCut(v || 0)}
              data-testid="row-cut"
            />
            <span className="visit-total">مبلغ پس از تخفیف <b>{formatToman(row.priceIrr-cut)} تومان</b></span>
          </label>
        )}
      </Dialog>
    </section>
  );
}
