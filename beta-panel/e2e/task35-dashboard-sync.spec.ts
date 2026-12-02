/**
 * Task 35 — scenarios 25/26: list/dashboard remain coherent after finance/lifecycle UI.
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, navLink, requireCreds } from "./helpers";

test.describe.configure({ mode: "serial" });

test("Task 35: appointments list still works after dashboard finance drawer", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/dashboard");
  await expect(page.getByTestId("dashboard-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("today-schedule")).toBeVisible({ timeout: 30_000 });

  const dashFinance = page.getByTestId("dashboard-open-finance").first();
  if (await dashFinance.isVisible().catch(() => false)) {
    await dashFinance.click();
    const more = page.getByTestId("finance-quick-MORE");
    if (await more.isVisible().catch(() => false)) {
      await more.click();
      const drawer = page.getByTestId("appointment-finance-drawer");
      await expect(drawer).toBeVisible({ timeout: 30_000 });
      await page.keyboard.press("Escape");
      await expect(drawer).toHaveCount(0);
    }
  }

  await page.goto("/appointments?view=list");
  await expect(page.getByTestId("appointments-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("appointments-list")).toBeVisible({ timeout: 30_000 });
});

test("Task 35: dashboard loads after appointment details open/close", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/appointments?view=list");
  await expect(page.getByTestId("appointments-page")).toBeVisible({ timeout: 30_000 });
  const openBtn = page.getByTestId("appointment-open").first();
  await expect(openBtn).toBeVisible({ timeout: 15_000 });
  await openBtn.click();
  const dialog = page.getByTestId("appointment-dialog");
  await expect(dialog.getByTestId("appointment-detail")).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await navLink(page, "داشبورد").click();
  await expect(page.getByTestId("dashboard-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("today-schedule")).toBeVisible({ timeout: 30_000 });
});
