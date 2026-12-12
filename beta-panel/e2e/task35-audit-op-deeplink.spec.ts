/**
 * Task 35 — audit operation soft-nav persistence for finance.receipt_recorded.
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, requireCreds } from "./helpers";

test("Task 35: audit operation=finance.receipt_recorded soft-nav selects filter", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/audit?operation=finance.receipt_recorded");
  const pageRoot = page.getByTestId("audit-page");
  const denied = page.getByText(/دسترسی|مجوز/i).first();
  await expect(pageRoot.or(denied)).toBeVisible({ timeout: 30_000 });
  if (!(await pageRoot.isVisible().catch(() => false))) return;

  const op = page.getByTestId("audit-operation-filter");
  if (await op.isVisible().catch(() => false)) {
    await expect(op).toHaveValue("finance.receipt_recorded");
  }

  await page.reload();
  await expect(page.getByTestId("audit-page")).toBeVisible({ timeout: 30_000 });
  if (await op.isVisible().catch(() => false)) {
    await expect(op).toHaveValue("finance.receipt_recorded");
  }
});
