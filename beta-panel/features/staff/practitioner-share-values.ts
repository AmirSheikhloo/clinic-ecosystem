import { normalizeInputDigits } from "@/lib/format/digits";

export type ShareKind = "PERCENT_BPS" | "FIXED_IRR";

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

export function previewFullCollection(kind: ShareKind, value: bigint, collected: bigint): bigint | null {
  if (kind === "FIXED_IRR") return value <= collected ? value : null;
  const numerator = value * collected;
  return numerator % BigInt(10000) === BigInt(0) ? numerator / BigInt(10000) : null;
}
