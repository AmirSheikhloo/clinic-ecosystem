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
