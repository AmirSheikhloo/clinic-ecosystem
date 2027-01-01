"use client";
import {renderContent,receiptCSS} from "./receipt-layout.cjs";
import type {Slip} from "./StationSettings";
import type {CSSProperties} from "react";

export function ReceiptPreview({rows,width=80}:{rows:Slip;width?:58|80}){
  return <div className="my-4 mx-auto w-fit max-w-full border border-[var(--ds-border)] bg-white p-2">
    <style>{receiptCSS}</style>
    <div className="receipt-slip" data-width={width} dir="rtl" style={{"--receipt-width":(width-9)+"mm"} as CSSProperties}
      dangerouslySetInnerHTML={{__html:renderContent(rows,width)}}/>
  </div>;
}
