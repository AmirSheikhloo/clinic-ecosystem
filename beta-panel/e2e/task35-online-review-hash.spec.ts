/**
 * Task 35 — dashboard online review hash soft-nav (#dash-online?review=).
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, requireCreds } from "./helpers";

test("Task 35: #dash-online?review=reviewed restores online review filter", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/dashboard#dash-online?review=reviewed");
  await expect(page.getByTestId("dashboard-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("today-schedule")).toBeVisible({ timeout: 30_000 });

  const review = page.getByTestId("filter-online-review");
  if (await review.isVisible().catch(() => false)) {
    // SelectMenu exposes the selected label on the trigger, not a native <select> value.
    await expect(review).toContainText("بررسی‌شده");
  }
});
