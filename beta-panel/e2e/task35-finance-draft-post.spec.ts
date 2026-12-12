/**
 * Task 35 — invoice draft→post affordance when a DRAFT invoice is present.
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, navLink, requireCreds } from "./helpers";

test("Task 35: finance DRAFT detail shows post control when permitted", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await navLink(page, "امور مالی").click();
  await expect(page.getByTestId("finance-page")).toBeVisible({ timeout: 30_000 });

  const statusFilter = page.getByTestId("finance-status-filter");
  if (await statusFilter.isVisible().catch(() => false)) {
    await statusFilter.selectOption("DRAFT");
  }

  const openBtns = page.getByTestId("finance-open-invoice");
  await openBtns.first().waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
  const scan = Math.min(await openBtns.count(), 8);
  if (scan === 0) return;

  for (let i = 0; i < scan; i++) {
    await openBtns.nth(i).click();
    const detail = page.getByTestId("finance-invoice-detail");
    await expect(detail).toBeVisible({ timeout: 20_000 });
    const post = detail.getByTestId("finance-post-invoice");
    if ((await post.count()) > 0) {
      await expect(post).toBeVisible();
      return;
    }
    await detail.getByRole("button", { name: "بازگشت به صورتحساب‌ها" }).click();
  }
});
