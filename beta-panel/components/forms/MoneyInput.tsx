"use client";
import { useState, type InputHTMLAttributes } from "react";
import { formatToman, parseTomanInput } from "@/lib/format/money";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "min" | "max" | "step"> & {
  valueIrr: number | "";
  onValueIrrChange: (value: number | "") => void;
  minIrr?: number;
  maxIrr?: number;
};

/** Keep all callers in integer rial; allow editing an exact decimal toman. */
export function MoneyInput({ valueIrr, onValueIrrChange, minIrr=0, maxIrr=Number.MAX_SAFE_INTEGER, className="", ...props }: Props) {
  const [draft,setDraft] = useState<{irr:number|"";text:string}|null>(null);
  const value = draft && draft.irr === valueIrr ? draft.text : valueIrr === "" ? "" : formatToman(valueIrr);
  return <input {...props} type="text" inputMode="decimal" dir="ltr" className={`ds-input tabular-nums text-start ${className}`} value={value}
    onChange={event => {
      const parsed = parseTomanInput(event.target.value,minIrr,maxIrr);
      if (!parsed) return;
      setDraft(parsed);onValueIrrChange(parsed.irr);
    }}
    onBlur={event => {setDraft(null); props.onBlur?.(event);}} />;
}
