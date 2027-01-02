import { formatToman } from "../../lib/format/money";
import type { Slip } from "./StationSettings";

export type ReceiptBrand = { clinic_name: string; version?: number };
export type ReceiptSnapshot = ReceiptBrand & {
  receipt_note?:string|null; invoice_number?: string; dossier_number?: string | null; jalali_date: string;
  time?: string | null; date_label?: string; patient_display: string;
  lines: { description: string; amount_irr: number; gross_irr: number; discount_irr: number;
    provider_name?: string | null; quantity_scaled?: number; quantity_scale?: number;
    course_session_hint?: string | null; adjustment_irr?: number; paid_irr?: number; outstanding_irr?: number }[];
  discount_irr: number; total_payable_irr: number; paid_irr?: number; outstanding_irr?: number;
};
const money = (n: number) => formatToman(n) + " تومان";
export function buildSlip(s: ReceiptSnapshot): Slip {
  const rows: Slip = [
    ["__header__", s.clinic_name], ["__title__", s.invoice_number ? "صورتحساب" : "پیش‌فاکتور · فاقد اعتبار پرداخت"],
    ["شماره پرونده", s.dossier_number || "—"],
  ];
  if (s.invoice_number) rows.push(["شماره قبض", s.invoice_number]);
  rows.push([s.date_label || "تاریخ پذیرش", s.jalali_date]);
  if (s.time) rows.push(["ساعت", s.time]);
  rows.push(["مراجعه‌کننده", s.patient_display]);
  if(s.receipt_note)rows.push(["یادداشت",s.receipt_note]);
  for (const l of s.lines) {
    rows.push(["__service__", l.description]);
    if (l.provider_name) rows.push(["درمانگر", l.provider_name]);
    if (l.course_session_hint) rows.push(["جلسه", l.course_session_hint]);
    const qty = l.quantity_scaled == null ? 1 : l.quantity_scaled / 10 ** (l.quantity_scale ?? 0);
    if (qty !== 1) rows.push(["تعداد", String(qty)]);
    rows.push(["مبلغ", money(l.gross_irr)], ["تخفیف", money(l.discount_irr)]);
    if (l.adjustment_irr) rows.push(["اصلاح مالی", money(l.adjustment_irr)]);
    if (l.paid_irr != null) rows.push(["دریافتی", money(l.paid_irr)]);
    if (l.outstanding_irr != null) rows.push(["بدهی", money(l.outstanding_irr)]);
  }
  rows.push(["__summary__", "جمع صورتحساب"], ["مجموع تخفیف", money(s.discount_irr)], ["مجموع قابل پرداخت", money(s.total_payable_irr)]);
  if (s.paid_irr != null) rows.push(["جمع دریافتی", money(s.paid_irr)], ["مانده", money(s.outstanding_irr ?? Math.max(0, s.total_payable_irr - s.paid_irr))]);
  return rows;
}
export function slipSections(rows: Slip) {
  const sections: {kind:string; title:string; rows:Slip}[] = [];
  for (const [label,value] of rows) {
    if (["__header__","__title__","__service__","__summary__","__footer__"].includes(label)) {
      sections.push({kind:label.slice(2,-2),title:value,rows:[]});
    } else {
      const preceding=sections.at(-1);
      if (!preceding || ["header","title","footer"].includes(preceding.kind)) sections.push({kind:"details",title:"",rows:[[label,value]]});
      else preceding.rows.push([label,value]);
    }
  }
  return sections;
}

export function combinedSlip(snapshots:ReceiptSnapshot[]):Slip{
  if(snapshots.length===1)return buildSlip(snapshots[0]);
  const rows:Slip=[["__header__",snapshots[0].clinic_name],["__title__","صورتحساب گروهی"]];
  for(const s of snapshots){
    const slip=buildSlip(s);
    rows.push(["__patient__",s.patient_display],...slip.slice(2,slip.findIndex(([k])=>k==="__summary__")).filter(([k])=>k!=="مراجعه‌کننده"));
  }
  const sum=(field:"discount_irr"|"total_payable_irr"|"paid_irr"|"outstanding_irr")=>money(snapshots.reduce((n,s)=>n+(s[field]??0),0));
  rows.push(["__summary__","جمع گروه"],["مجموع تخفیف",sum("discount_irr")],["مجموع قابل پرداخت",sum("total_payable_irr")],
    ["جمع دریافتی",sum("paid_irr")],["مانده",sum("outstanding_irr")]);
  return rows;
}
