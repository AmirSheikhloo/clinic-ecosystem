import { allocateFixedDiscountIrr } from "../../lib/checkout-intent";
import type { DraftServiceLine } from "./types";
import type { DeskDiscount } from "./ReviewDiscounts";

export function deskTotals(lines: DraftServiceLine[], discount: DeskDiscount) {
  const gross = lines.reduce((s, l) => s + l.priceIrr, 0);
  const own = lines.map((l) => Math.max(0, Math.min(l.priceIrr, l.discountIrr ?? 0)));
  const base = lines.map((l, i) => l.priceIrr - own[i]);
  const global =
    discount.mode === "fixed"
      ? allocateFixedDiscountIrr(base, discount.fixed)
      : base.map((n) =>
          discount.mode === "percent" ? Number((BigInt(n) * BigInt(discount.bps)) / BigInt(10000)) : 0,
        );
  const cuts = own.map((n, i) => n + global[i]);
  const lineCut = own.reduce((s, n) => s + n, 0);
  const totalCut = cuts.reduce((s, n) => s + n, 0);
  return { gross, cuts, lineCut, totalCut, globalCut: totalCut - lineCut, payable: gross - totalCut };
}

export const methods = { CASH: "نقدی", POS: "کارت‌خوان", MANUAL_CARD_TRANSFER: "کارت‌به‌کارت" };
export type Method = keyof typeof methods;
export type Tender = Partial<Record<Method, number>>;
export function splitDue(tender: Tender, due: number, except?: Method) {
  return Math.max(
    0,
    due - Object.entries(tender).reduce((n, [method, v]) => n + (method === except ? 0 : v), 0),
  );
}
