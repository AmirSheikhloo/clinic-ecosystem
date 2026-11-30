import { toLatinDigits } from "./digits";

/** IRR remains the integer persistence/API unit. Toman is presentation/input only.
 * One rial is exactly 0.1 toman; do not round away historical sub-toman values.
 */
export function formatToman(irr: number): string {
  if (!Number.isSafeInteger(irr)) return "—";
  const abs = Math.abs(irr);
  const whole = Math.floor(abs / 10).toLocaleString("en-US");
  return (irr < 0 ? "-" : "") + whole + (abs % 10 ? "." + abs % 10 : "");
}

export function parseTomanInput(raw: string, minIrr = 0, maxIrr = Number.MAX_SAFE_INTEGER): { irr: number | ""; text: string } | null {
  const clean = toLatinDigits(raw).replace(/[,٬\s]/g, "").replace("٫", ".");
  if (clean === "" || (clean === "-" && minIrr < 0)) return {irr:"",text:clean};
  if (!/^-?\d+(?:\.\d?)?$/.test(clean) || (clean.startsWith("-") && minIrr >= 0)) return null;
  const [whole,fraction=""] = clean.replace(/^-/, "").split(".");
  if (whole.length > 30) return null;
  const integer = (BigInt(whole) * BigInt(10) + BigInt(fraction || "0")) * (clean.startsWith("-") ? BigInt(-1) : BigInt(1));
  const min = BigInt(minIrr), max = BigInt(Math.max(minIrr,maxIrr));
  const clamped = integer < min ? min : integer > max ? max : integer;
  const irr = Number(clamped);
  return {irr,text:clamped !== integer ? formatToman(irr) : (clean.startsWith("-")?"-":"") + BigInt(whole).toLocaleString("en-US") + (clean.includes(".") ? "."+fraction : "")};
}
