import { expect, test } from "@playwright/test";
import { bff, credsFromEnv, loginAs } from "./ops-helpers";
import { fillJalaliDate } from "./jalali-helpers";
import { shiftTehranYmd, tehranTodayYmd } from "../lib/tehran";

test("records an agreed due date, shows the historical date and removes it without changing the amount owed", async ({ page }) => {
  await loginAs(page, credsFromEnv("OWNER"));
  const cutoff = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const report = await bff(page, "GET", `/api/v1/finance/receivables?end_at_utc=${encodeURIComponent(cutoff)}`);
  expect(report.status).toBe(200);
  const invoice = (report.body?.items as { id: string; invoice_number: string; outstanding_irr: string }[])[0];
  expect(invoice).toBeDefined();
  await page.goto("/finance?report=receivables");
  const section = page.getByTestId("finance-receivables");
  const row = section.getByRole("row").filter({ hasText: invoice.invoice_number });
  await row.getByRole("button", { name: "سررسید", exact: true }).click();
  const dialog = page.getByTestId("receivable-due-date-dialog");
  await fillJalaliDate(page, "receivable-due-date", shiftTehranYmd(tehranTodayYmd(), -1));
  await dialog.getByLabel("دلیل ثبت یا اصلاح").fill("توافق پرداخت با بیمار ثبت شد");
  await dialog.getByLabel("مرجع توافق").fill("توافق پذیرش آزمایشی");
  await dialog.getByRole("button", { name: "ثبت سررسید", exact: true }).click();
  await expect(dialog.getByText("تغییر سررسید ثبت شد.")).toBeVisible();
  await expect(dialog.getByText("توافق پرداخت با بیمار ثبت شد")).toBeVisible();
  await expect(row.getByText("گذشته از سررسید")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("receivable-due-date.png") });
  await dialog.getByLabel("برداشتن سررسید ثبت‌شده").check();
  await dialog.getByLabel("دلیل ثبت یا اصلاح").fill("توافق جدید تاریخ مشخصی ندارد");
  await dialog.getByLabel("مرجع توافق").fill("صورت‌جلسه اصلاح آزمایشی");
  await dialog.getByRole("button", { name: "ثبت برداشتن سررسید" }).click();
  await expect(dialog.getByText("سررسید برداشته شد", { exact: true })).toBeVisible();

  const after = await bff(page, "GET", `/api/v1/finance/receivables?end_at_utc=${encodeURIComponent(cutoff)}`);
  const updated = (after.body?.items as { id: string; outstanding_irr: string; due_date: string | null }[])
    .find(item => item.id === invoice.id);
  expect(updated?.due_date).toBeNull();
  expect(updated?.outstanding_irr).toBe(invoice.outstanding_irr);
});
