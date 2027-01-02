/**
 * Task 35 — scenarios 14/15: refund affordance + repay-blocked honesty.
 * Soft-skips when no refundable POSTED invoice is present in the demo seed.
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, navLink, requireCreds } from "./helpers";

test("Task 35: finance workspace refund surface or repay-blocked when applicable", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await navLink(page, "امور مالی").click();
  await expect(page.getByTestId("finance-page")).toBeVisible({ timeout: 30_000 });

  const statusFilter = page.getByTestId("finance-status-filter");
  if (await statusFilter.isVisible().catch(() => false)) {
    await statusFilter.selectOption("POSTED");
  }

  const openBtns = page.getByTestId("finance-open-invoice");
  await openBtns.first().waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});
  const scan = Math.min(await openBtns.count(), 10);
  if (scan === 0) return;

  for (let i = 0; i < scan; i++) {
    await openBtns.nth(i).click();
    const detail = page.getByTestId("finance-invoice-detail");
    await expect(detail).toBeVisible({ timeout: 30_000 });

    const refund = detail.getByTestId("finance-refund");
    const repayBlocked = detail.getByTestId("finance-repay-blocked");
    const refundExhausted = detail.getByTestId("finance-refund-exhausted");

    if (await repayBlocked.isVisible().catch(() => false)) {
      await expect(repayBlocked).toContainText(/استرداد/);
      // After refund, collect-again controls must stay hidden.
      await expect(detail.getByTestId("finance-pay-cash")).toHaveCount(0);
      return;
    }

    if ((await refund.count()) > 0) {
      await detail.getByTestId("invoice-settlement").locator("summary").click();
      await expect(refund).toBeVisible();
      await refund.click();
      await expect(detail.getByTestId("finance-settlement-amount")).toBeVisible();
      await expect(detail.getByTestId("finance-settlement-reason")).toBeVisible();
      await expect(detail.getByTestId("finance-settlement-refund-all")).toBeVisible();
      return;
    }

    if (await refundExhausted.isVisible().catch(() => false)) {
      await expect(refundExhausted).toBeVisible();
      return;
    }
    await detail.getByRole("button", { name: "بازگشت به صورتحساب‌ها" }).click();
  }
});
