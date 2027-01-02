import { expect, test } from "@playwright/test";
import { bff, credsFromEnv, loginAs } from "./ops-helpers";

test("an authorized owner can record and resolve a shift discrepancy without replacing the cash facts", async ({ page }) => {
  await loginAs(page, credsFromEnv("OWNER"));
  const label = "صندوق بررسی پذیرش مرورگر";
  const department = await bff(page, "POST", "/api/v1/ops/departments", {
    body: { department_code: `ZZZ-CASH-REVIEW-${Date.now()}`, department_name: "بخش آزمایشی بررسی صندوق" },
  });
  expect(department.status).toBe(200);
  const open = await bff(page, "POST", "/api/v1/finance/shifts", {
    body: { label, department_id: department.body?.id, opening_cash_irr: 100_000 },
    headers: { "Idempotency-Key": crypto.randomUUID() },
  });
  expect(open.status).toBe(200);
  const close = await bff(page, "POST", `/api/v1/finance/shifts/${open.body?.id}/close`, {
    body: { counted_cash_irr: 90_000 },
    headers: { "Idempotency-Key": crypto.randomUUID() },
  });
  expect(close.status).toBe(200);
  const initialVariance = close.body?.variance_irr;

  await page.goto("/finance");
  await page.getByRole("button", { name: "شیفت‌های بسته", exact: true }).click();
  const row = page.getByTestId("cashier-shift-row").filter({ hasText: label });
  await expect(row.getByText("در انتظار بررسی")).toBeVisible();
  await row.getByRole("button", { name: "پیگیری مغایرت" }).click();
  const dialog = page.getByTestId("cashier-discrepancy-dialog");
  await dialog.getByLabel("توضیح").fill("رسید و شمارش نقدی تطبیق داده شد");
  await dialog.getByRole("button", { name: "ثبت بررسی" }).click();
  await expect(dialog.getByText("بررسی‌شده", { exact: true })).toBeVisible();
  await dialog.getByLabel("توضیح").fill("مدرک بررسی در بایگانی داخلی ثبت شد");
  await dialog.getByRole("button", { name: "ثبت پایان پیگیری" }).click();
  await expect(dialog.getByText("پیگیری پایان یافت", { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("cashier-discrepancy-history.png") });
  await dialog.getByRole("button", { name: "بستن", exact: true }).last().click();
  await expect(row.getByText("پیگیری پایان یافت", { exact: true })).toBeVisible();

  const final = await bff(page, "GET", "/api/v1/finance/shifts");
  expect(final.status).toBe(200);
  const resolved = (final.body?.items as { id: string; variance_irr: string }[]).find(item => item.id === open.body?.id);
  expect(resolved?.variance_irr).toBe(initialVariance);
  const inactive = await bff(page, "PATCH", `/api/v1/ops/departments/${department.body?.id}`, {
    body: { expected_version: 1, is_active: false, reason: "پایان آزمون مغایرت صندوق" },
  });
  expect(inactive.status).toBe(200);
});
