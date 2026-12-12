import type { IconName } from "@/components/ui/icon-paths";

export type FinanceTone = "paid" | "partial" | "unpaid" | "refund" | "review" | "neutral";

/** Presentation only: never infer a ledger balance from a color. */
export function financeTone(code: string | null | undefined): FinanceTone {
  switch (code) {
    case "PAID": return "paid";
    case "PARTIAL": return "partial";
    case "UNPAID": return "unpaid";
    case "PARTIAL_REFUND": case "FULL_REFUND": return "refund";
    case "ZERO_PAYABLE": case "NO_PAYMENT": case "NO_INVOICE": case "DRAFT":
    case "INVOICE_REQUIRED": case "PACKAGE_COVERED": return "neutral";
    default: return "review";
  }
}
export function financeStatusIcon(code: string | null | undefined): IconName {
  if (code === "DRAFT") return "list";
  switch (financeTone(code)) {
    case "paid": return "check";
    case "partial": return "clock";
    case "unpaid": return "wallet";
    case "refund": return "refresh";
    case "review": return "alert";
    case "neutral": return "info";
  }
}
