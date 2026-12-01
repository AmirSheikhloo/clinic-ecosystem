import { normalizeInputDigits } from "../../lib/format/digits";

export function parseStockQuantity(raw: string, scale: number): number | null {
  if (!Number.isInteger(scale) || scale < 0 || scale > 6) return null;
  const normalized = normalizeInputDigits(raw).trim().replace(/٫/g,".");
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null;
  const [whole, fraction = ""] = normalized.split(".");
  if (fraction.length > scale || whole.length > 16) return null;
  const scaled = BigInt(whole + fraction.padEnd(scale,"0"));
  return scaled > BigInt(0) && scaled <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(scaled) : null;
}

export function parseStockThreshold(raw: string, scale: number): number | null {
  if (!Number.isInteger(scale) || scale < 0 || scale > 6) return null;
  const normalized = normalizeInputDigits(raw).trim().replace(/٫/g, ".");
  if (/^0+(?:\.0+)?$/.test(normalized) && (normalized.split(".")[1]?.length ?? 0) <= scale) return 0;
  return parseStockQuantity(raw, scale);
}

export function formatStockQuantity(raw: string, scale: number): string {
  if (!/^\d+$/.test(raw) || !Number.isInteger(scale) || scale < 0 || scale > 6) return "—";
  const digits = raw.padStart(scale+1,"0");
  if (scale === 0) return digits.replace(/\B(?=(\d{3})+(?!\d))/g,",");
  const whole = digits.slice(0,-scale).replace(/\B(?=(\d{3})+(?!\d))/g,",");
  const fraction = digits.slice(-scale).replace(/0+$/,"");
  return fraction ? whole + "." + fraction : whole;
}
