import { normalizeInputDigits } from "@/lib/format/digits";

export type ShareKind = "PERCENT_BPS" | "FIXED_IRR";
export type ShareDiscountPolicy = "AFFECTS_SHARE" | "CLINIC_FUNDED";

function parseScaled(raw: string, digits: number): bigint | null {
  const value = normalizeInputDigits(raw).replace(/[,٬]/g, "").replace("٫", ".").trim();
  if (!new RegExp(`^\\d{1,16}(?:\\.\\d{1,${digits}})?$`).test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const scaled = BigInt(whole + fraction.padEnd(digits, "0"));
  return scaled <= BigInt(Number.MAX_SAFE_INTEGER) ? scaled : null;
}

export function parseShareValue(kind: ShareKind, value: string): bigint | null {
  const parsed = parseScaled(value, kind === "PERCENT_BPS" ? 2 : 1);
  return kind === "PERCENT_BPS" && parsed !== null && parsed > BigInt(10000) ? null : parsed;
}

export function shareInputValue(kind: ShareKind, amount: string): string {
  const divisor = kind === "PERCENT_BPS" ? BigInt(100) : BigInt(10);
  const value = BigInt(amount);
  const fraction = (value % divisor).toString().padStart(divisor === BigInt(100) ? 2 : 1, "0").replace(/0+$/, "");
  return `${value / divisor}${fraction ? `.${fraction}` : ""}`;
}

export function previewFullCollection(
  kind: ShareKind,
  value: bigint,
  gross: bigint,
  discount = BigInt(0),
  policy: ShareDiscountPolicy = "AFFECTS_SHARE",
): bigint | null {
  const payable = gross - discount;
  if (gross <= BigInt(0) || discount < BigInt(0) || payable <= BigInt(0)) return null;
  if (value < BigInt(0) || value > (kind === "FIXED_IRR" ? gross : BigInt(10000))) return null;
  const basis = policy === "AFFECTS_SHARE" ? payable : gross;
  const denominator = kind === "FIXED_IRR" ? gross : BigInt(10000);
  return (BigInt(2) * value * basis + denominator) / (BigInt(2) * denominator);
}
