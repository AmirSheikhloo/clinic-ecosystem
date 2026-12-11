import { toLatinDigits } from "./format/digits";

/**
 * Normalize phone input for storage/search: Persian/Arabic digits → Latin,
 * keep digits and a leading '+', preserve as string (no Number coercion).
 */
export function normalizePhoneInput(value: string): string {
  const latin = toLatinDigits(value).trim();
  let out = "";
  for (const ch of latin) {
    if (ch >= "0" && ch <= "9") {
      out += ch;
      continue;
    }
    if (ch === "+" && out.length === 0) {
      out += "+";
    }
  }
  return out.slice(0, 20);
}

/** Desk entry is 11 local digits. Pasted +98 equivalents are normalized before truncation. */
export function normalizeDeskPhoneInput(value: string): string {
  const normalized = normalizePhoneInput(value);
  return (normalized.startsWith("+98") ? "0" + normalized.slice(3) : normalized.replace(/\D/g, "")).slice(0, 11);
}
export function isValidDeskPhone(value: string): boolean {
  return /^0[1-9]\d{9}$/.test(value);
}
