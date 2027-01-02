"use client";
import { useState,useRef,useEffect } from "react";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { MoneyInput } from "@/components/forms/MoneyInput";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/forms/SegmentedControl";
import { useApiQuery } from "@/lib/use-api-query";
import { formatToman } from "@/lib/format/money";
import type { DeskDiscount } from "./ReviewDiscounts";
import { methods, splitDue, type Tender, type Method } from "./desk-amounts";
import type { DraftServiceLine } from "./types";

export type Payment = {
  method: Method | "NONE" | "SPLIT";
  amounts: Tender;
  creditId: string;
  credit: number;
  advance: number;
};
export const empty: Payment = { method: "NONE", amounts: {}, creditId: "", credit: 0, advance: 0 };
type Props = {
  value: Payment;
  onChange: (v: Payment) => void;
  due: number;
  patient: string;
  canPay: boolean;
  canCredit: boolean;
  line?: DraftServiceLine;
  review?: boolean;
};
export function calculatePayment(value: Payment, due: number) {
  const credit = Math.min(value.credit, due);
  const rest = due - credit;
  const advance =
    rest > 0 && !credit && (value.method === "CASH" || value.method === "POS") ? value.advance : 0;
  const amounts: Tender =
    value.method === "NONE"
      ? {}
      : value.method === "SPLIT"
        ? value.amounts
        : { [value.method]: advance ? rest + advance : Math.min(rest, value.amounts[value.method] ?? rest) };
  const payments = Object.entries(amounts)
    .filter(([, n]) => n > 0)
    .map(([method, amount_irr]) => ({ method, amount_irr }));
  const received = payments.reduce((n, p) => n + p.amount_irr, 0);
  return { credit, rest, advance, amounts, payments, received, remaining: rest + advance - received };
}
// Keep the desk draft in the same integer-rial tender representation as checkout.
function PaymentRows({ value, onChange, due }: Pick<Props, "value" | "onChange" | "due">) {
  const { rest, amounts, advance, remaining } = calculatePayment(value, due);
  const choices = Object.keys(methods) as Method[];
  const rows = choices.filter((m) => amounts[m] !== undefined);
  const available = choices.filter((m) => !rows.includes(m));
  function update(next: Tender) {
    const keys = Object.keys(next) as Method[];
    onChange({
      ...value,
      method: keys.length > 1 ? "SPLIT" : (keys[0] ?? "NONE"),
      amounts: next,
      advance: 0,
    });
  }
  if (!rest) return null;
  return (
    <div className="visit-tenders">
      <div className="visit-tender-labels">
        <b>روش پرداخت</b>
        <b>مبلغ دریافتی</b>
      </div>
      {(rows.length ? rows : [null]).map((method) => (
        <div key={method ?? "none"} className="visit-tender">
          <SelectMenu placeholder="روش پرداخت" value={method??""} testId={"visit-method-"+(method??"none")}
            options={[{value:"",label:"بدون دریافت"},...choices.filter(m=>m===method||!rows.includes(m)).map(m=>({value:m,label:methods[m]}))]}
            onChange={option=>{
              const next={...amounts};
              if(method)delete next[method];
              const selected=option as Method|"";
              if(selected)next[selected]=method?(advance?rest:amounts[method]):rest;
              update(next);
            }}/>
          <div className="tender-value"><MoneyInput
            aria-label={method ? "مبلغ " + methods[method] : "مبلغ پرداخت"}
            disabled={!method || !!advance}
            data-testid={method ? "pay-" + method : "visit-no-payment"}
            maxIrr={method ? splitDue(amounts, rest, method) : 0}
            valueIrr={method ? amounts[method] || "" : ""}
            placeholder="0"
            onValueIrrChange={(n) => {
              if (method) update({ ...amounts, [method]: n || 0 });
            }}
          /><small>تومان</small></div>
          <Button
            variant="ghost"
            icon="trash"
            disabled={!method}
            aria-label={"حذف " + (method ? methods[method] : "روش پرداخت")}
            onClick={() => {
              if (method) {
                const next = { ...amounts };
                delete next[method];
                update(next);
              }
            }}
          />
        </div>
      ))}
      {rows.length > 0 && available.length > 0 && !advance && (
        <Button
          variant="ghost"
          icon="plus"
          data-testid="visit-add-method"
          onClick={() => update({ ...amounts, [available[0]]: Math.max(0, remaining) })}
        >
          افزودن روش پرداخت
        </Button>
      )}
    </div>
  );
}

export function DeskPayment({ value, onChange, due, patient, canPay, canCredit, line, review }: Props) {
  const creditQuery = useApiQuery<{ items: { id: string; receipt_number: string; available_irr: string }[] }>(
    canCredit ? `/api/v1/finance/desk-credit/${patient}` : null,
    "اعتبار بیمار در دسترس نیست",
  );
  const credits = creditQuery.data?.items ?? [];
  const source = credits.find((i) => i.id === value.creditId);
  const { rest, advance, remaining, received, credit } = calculatePayment(value, due);
  const prepay = line?.billAhead ? undefined : line?.advance;
  const single = value.method !== "SPLIT" && value.method !== "NONE";
  const [count, setCount] = useState(1);
  if (!canPay) return <p className="ds-hint">فقط امکان ثبت بدون دریافت وجه وجود دارد.</p>;
  return (
    <div className="visit-payment space-y-3">
      {credits.length > 0 && due > 0 && (
        <div className="grid grid-cols-2 gap-2">
          <SelectMenu label="اعتبار موجود" value={value.creditId}
            options={[{value:"",label:"بدون مصرف اعتبار"},...credits.map(c=>({value:c.id,label:formatToman(c.available_irr)+" — "+c.receipt_number.slice(-6)}))]}
            onChange={creditId=>onChange({...value,method:"NONE",amounts:{},advance:0,creditId,credit:0})}/>
          {source && (
            <label>
              مصرف اعتبار (تومان)
              <MoneyInput
                maxIrr={Math.min(due, Number(source.available_irr))}
                valueIrr={value.credit || ""}
                onValueIrrChange={(v) =>
                  onChange({ ...value, method: "NONE", advance: 0, credit: v || 0, amounts: {} })
                }
              />
            </label>
          )}
        </div>
      )}
      {creditQuery.error && <p className="ds-hint">{creditQuery.error.message}</p>}
      {review ? (
        <PaymentRows value={value} onChange={onChange} due={due} />
      ) : (
        <>
          <div role="group" aria-label="روش پرداخت" className="flex flex-wrap gap-1">
            {([...Object.keys(methods), "SPLIT", "NONE"] as Payment["method"][]).map((m) => (
              <Button
                key={m}
                size="sm"
                variant={value.method === m ? "primary" : "subtle"}
                aria-pressed={value.method === m}
                data-testid={`cashier-pay-${m.toLowerCase()}`}
                onClick={() => onChange({ ...value, method: m, amounts: {}, advance: 0 })}
              >
                {m === "SPLIT" ? "ترکیبی" : m === "NONE" ? "بدون دریافت" : methods[m]}
              </Button>
            ))}
          </div>
          {rest > 0 && value.method !== "NONE" && (
            <div className="grid gap-2 sm:grid-cols-3">
              {(Object.keys(methods) as Method[])
                .filter((m) => !single || m === value.method)
                .map((m) => (
                  <label key={m} className={single ? "sm:col-span-3" : ""}>
                    {methods[m]} (تومان)
                    <MoneyInput
                      valueIrr={advance ? rest + advance : (value.amounts[m] ?? "")}
                      maxIrr={single ? rest : splitDue(value.amounts, rest, m)}
                      disabled={!!advance}
                      placeholder={formatToman(single ? rest : splitDue(value.amounts, rest, m))}
                      data-testid={single ? "cashier-pay-amount" : "pay-" + m}
                      onValueIrrChange={(n) =>
                        onChange({ ...value, amounts: { ...value.amounts, [m]: n || 0 } })
                      }
                    />
                  </label>
                ))}
            </div>
          )}
        </>
      )}
      {prepay &&
        line &&
        prepay.remaining > 0 &&
        (prepay.all || prepay.some) &&
        rest > 0 &&
        !value.credit &&
        (value.method === "CASH" || value.method === "POS") && (
          <div className="space-y-2">
            <p>پیش‌پرداخت جلسات بعد · اعتبار بیمار</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="ghost" onClick={() => onChange({ ...value, advance: 0 })}>
                فقط جلسه فعلی
              </Button>
              {prepay.some && prepay.remaining > 1 && (
                <>
                  <input
                    className="ds-input"
                    style={{ width: 78 }}
                    aria-label="تعداد جلسات آینده"
                    min={1}
                    max={prepay.remaining - 1}
                    type="number"
                    value={count}
                    onChange={(e) => {
                      setCount(+e.target.value);
                      onChange({ ...value, advance: 0 });
                    }}
                  />
                  <Button
                    size="sm"
                    variant="subtle"
                    disabled={count < 1 || count >= prepay.remaining || !Number.isInteger(count)}
                    onClick={() => onChange({ ...value, advance: count * line.priceIrr })}
                  >
                    افزودن اعتبار چند جلسه
                  </Button>
                </>
              )}
              {prepay.all && (
                <Button
                  variant="subtle"
                  size="sm"
                  onClick={() => onChange({ ...value, advance: prepay.remaining * line.priceIrr })}
                >
                  تمام جلسات باقی‌مانده
                </Button>
              )}
            </div>
            {advance > 0 && (
              <p>
                {formatToman(advance)} تومان اعتبار به بیمار اضافه می‌شود. تعرفه روز مراجعه ملاک است و این
                اعتبار به‌تنهایی نوبت ایجاد نمی‌کند.
              </p>
            )}
          </div>
        )}
      {review && (
        <div className="visit-pay-row">
          <span>جمع دریافتی</span>
          <b>{formatToman(received)} تومان</b>
        </div>
      )}
      {review && !!credit && (
        <div className="visit-pay-row">
          <span>مصرف اعتبار</span>
          <b>{formatToman(credit)} تومان</b>
        </div>
      )}
      <div className="visit-total">
        <span>مانده پس از پرداخت</span>
        <b data-testid="payment-remaining">{formatToman(remaining)} تومان</b>
      </div>
    </div>
  );
}

export function OverallDiscount({
  value,
  onChange,
  limit,
}: {
  value: DeskDiscount;
  onChange: (d: DeskDiscount) => void;
  limit: number;
}) {
  const [open, setOpen] = useState(false);
  const box=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!open)return;
    function outside(e:Event){if(!box.current?.contains(e.target as Node))setOpen(false);}
    function escape(e:KeyboardEvent){if(e.key==="Escape"){e.stopPropagation();e.preventDefault();setOpen(false);box.current?.querySelector("button")?.focus();}}
    document.addEventListener("click",outside,true);
    window.addEventListener("keydown",escape,true);
    return ()=>{document.removeEventListener("click",outside,true);window.removeEventListener("keydown",escape,true);};
  },[open]);
  return (
    <div className="visit-discount" ref={box}>
      <Button variant="subtle" className={!open && (value.fixed||value.bps)?"desk-action-set":""} size="sm" icon="percent" aria-label="تخفیف فاکتور" data-tip="تخفیف فاکتور" aria-expanded={open} onClick={() => setOpen(!open)}/>
      <div className="desk-expand" data-open={open} inert={!open}><div>
          <SegmentedControl
            label="نوع تخفیف"
            value={value.mode}
            testId="cashier-discount-mode"
            options={[
              { value: "none", label: "بدون تخفیف", testId: "cashier-discount-none" },
              { value: "fixed", label: "مبلغ ثابت", testId: "cashier-discount-fixed-mode" },
              { value: "percent", label: "درصدی", testId: "cashier-discount-percent-mode" },
            ]}
            onChange={(mode) => onChange({ mode, fixed: 0, bps: 0 })}
          />
          {value.mode === "fixed" ? (
            <label>
              تخفیف (تومان)
              <MoneyInput
                valueIrr={value.fixed || ""}
                maxIrr={limit}
                onValueIrrChange={(v) => onChange({ ...value, fixed: v || 0 })}
                data-testid="cashier-discount"
              />
            </label>
          ) : value.mode === "percent" ? (
            <label>
              درصد تخفیف
              <input
                type="number"
                className="ds-input"
                min={0}
                max={100}
                step={0.01}
                value={value.bps / 100}
                onChange={(e) =>
                  onChange({
                    ...value,
                    bps: Math.round(Math.max(0, Math.min(100, +e.target.value || 0)) * 100),
                  })
                }
                data-testid="cashier-discount-bps"
              />
            </label>
          ) : null}
      </div></div>
    </div>
  );
}

type Note=import("./desk-group").DeskNote;
export function CheckoutNotes({patients,notes,save}:{patients:{id:string;name:string}[];notes:Record<string,Note>;save:(id:string,value?:Note)=>void}){
  const [open,toggle]=useState(false);
  const [id,choose]=useState("");
  const [body,edit]=useState("");
  const [print,allow]=useState(false);
  const box=useRef<HTMLDivElement>(null);
  function load(patient:string){
    choose(patient);edit(notes[patient]?.body??"");allow(!!notes[patient]?.print_on_receipt);
  }
  useEffect(()=>{
    if(!open)return;
    function outside(e:Event){if(!box.current?.contains(e.target as Node))toggle(false);}
    function key(e:KeyboardEvent){if(e.key==="Escape"){e.stopPropagation();e.preventDefault();toggle(false);}}
    document.addEventListener("click",outside,true);
    window.addEventListener("keydown",key,true);
    return ()=>{document.removeEventListener("click",outside,true);window.removeEventListener("keydown",key,true)};
  },[open]);
  return <div ref={box} className="desk-notes">
    <Button icon="note" variant="subtle" size="sm" aria-expanded={open} aria-label="یادداشت نوبت" data-tip="یادداشت نوبت"
      className={patients.some(p=>notes[p.id])?"desk-action-set":""}
      onClick={()=>{load(patients[0].id);toggle(!open)}}/>
    <div className="desk-expand" data-open={open} inert={!open}><div><div className="grid gap-3 pt-3">
      {patients.length>1&&<label>یادداشت برای
        <select className="ds-input" value={id} onChange={e=>load(e.target.value)}>{patients.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>
      </label>}
      <textarea className="ds-input" style={{height:92}} aria-label="متن یادداشت" placeholder="برای نوبت‌های این بیمار در این فاکتور" maxLength={400} value={body} onChange={e=>edit(e.target.value)}/>
      <label className="flex items-center gap-2"><input type="checkbox" checked={print} onChange={e=>allow(e.target.checked)}/>روی فیش بیمار هم چاپ شود</label>
      <div className="flex gap-2">
        <Button size="sm" disabled={!body.trim()} onClick={()=>{save(id,{body:body.trim(),print_on_receipt:print});toggle(false)}}>ثبت یادداشت</Button>
        <Button size="sm" variant="ghost" icon="trash" className="desk-delete-note" onClick={()=>{save(id);toggle(false)}}>حذف یادداشت</Button>
      </div>
    </div></div></div>
  </div>
}
