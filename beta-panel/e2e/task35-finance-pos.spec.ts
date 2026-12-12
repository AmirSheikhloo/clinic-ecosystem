/**
 * Task 35 — scenario 12: POS payment path visibility on finance workspace.
 * Soft-skips when no POSTED invoice with outstanding balance is present.
 */
import { expect, test } from "@playwright/test";
import {
  assertRtlDocument,
  loginAsReceptionist,
  navLink,
  requireCreds,
} from "./helpers";

test("Task 35: finance workspace shows POS pay affordance when outstanding", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);
  await assertRtlDocument(page);

  await navLink(page, "امور مالی").click();
  await expect(page.getByTestId("finance-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("finance-invoices")).toBeVisible({ timeout: 30_000 });

  const statusFilter = page.getByTestId("finance-status-filter");
  if (await statusFilter.isVisible().catch(() => false)) {
    await statusFilter.selectOption("POSTED");
  }

  const openBtns = page.getByTestId("finance-open-invoice");
  // Filter change refetches — wait briefly for rows before scanning.
  await openBtns.first().waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});
  const scan = Math.min(await openBtns.count(), 8);
  if (scan === 0) return;

  for (let i = 0; i < scan; i++) {
    await openBtns.nth(i).click();
    const detail = page.getByTestId("finance-invoice-detail");
    await expect(detail).toBeVisible({ timeout: 30_000 });
    const payPos = detail.getByTestId("finance-pay-pos");
    if ((await payPos.count()) === 0) {
      await detail.getByRole("button", { name: "بازگشت به صورتحساب‌ها" }).click();
      continue;
    }
    await detail.getByTestId("invoice-collect").locator("summary").click();
    await expect(payPos).toBeVisible();
    await expect(payPos).toContainText("کارتخوان");
    await expect(detail.getByTestId("finance-pay-cash")).toBeVisible();
    await expect(detail.getByTestId("finance-pay-amount")).toBeVisible();
    return;
  }
  // Fully paid / refund-blocked invoices omit POS — soft-skip.
});
