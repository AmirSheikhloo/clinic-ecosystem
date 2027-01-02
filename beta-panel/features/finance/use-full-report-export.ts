"use client";

import { useRef, useState } from "react";
import { apiJson } from "@/lib/api";
import { download, printReport } from "./FinancePerformance";

export function useFullReportExport<T>(path: string, presentation: {
  headings: string[];
  output: (data: T) => string[][];
  filename: string;
  section: string;
  title: string;
  period?: string;
  unit?: string;
}) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(print: boolean) {
    if (pending.current) return;
    setError("");
    const view = print ? window.open("", "_blank") : null;
    if (print && !view) {
      setError("مرورگر پنجرهٔ چاپ را مسدود کرد.");
      return;
    }
    if (view) {
      view.opener = null;
      view.document.documentElement.dir = "rtl";
      view.document.body.textContent = "در حال آماده‌سازی گزارش…";
    }
    pending.current = true;
    setBusy(true);
    try {
      const result = await apiJson<T>(path, {fallbackMessage:"دریافت خروجی کامل گزارش ناموفق بود"});
      if (!result.ok) {
        view?.close();
        setError(result.message);
        return;
      }
      const {headings, output, filename, section, title, period="", unit="ریال"} = presentation;
      const rows = output(result.data);
      if (view) {
        if (!view.closed) printReport([{title:section,headings,rows}],period,title,unit,view);
      } else {
        download([headings,...rows],filename);
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return {run,busy,error};
}
