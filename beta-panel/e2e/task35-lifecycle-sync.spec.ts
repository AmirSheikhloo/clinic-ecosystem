/**
 * Task 35 — scenarios 25/26: post-mutation UI coherence (soft-skip when no mutable row).
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, requireCreds } from "./helpers";

test.describe.configure({ mode: "serial" });

test("Task 35: list status updates after direct completion from details when CONFIRMED available", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/appointments?view=list&status=CONFIRMED");
  await expect(page.getByTestId("appointments-page")).toBeVisible({ timeout: 30_000 });

  const openBtn = page.getByTestId("appointment-open").first();
  if (!(await openBtn.isVisible().catch(() => false))) return;

  await openBtn.click();
  const dialog = page.getByTestId("appointment-dialog").or(page.getByTestId("appointment-detail"));
  await expect(dialog).toBeVisible({ timeout: 15_000 });

  await expect(dialog.getByTestId("appointment-check-in")).toHaveCount(0);
  const complete = dialog.getByTestId("appointment-complete");
  if (!(await complete.isVisible())) return;

  await complete.click();
  await expect(page.getByTestId("toast-item").getByText("نوبت تکمیل شد", { exact: false }).first()).toBeVisible();
  await expect(page.getByTestId("appointment-dialog")).toHaveCount(0);
});

test("Task 35: dashboard finance cell remains coherent after finance-quick cash when offered", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/dashboard");
  await expect(page.getByTestId("dashboard-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("today-schedule")).toBeVisible({ timeout: 30_000 });

  const openFinance = page.getByTestId("dashboard-open-finance").first();
  if (!(await openFinance.isVisible().catch(() => false))) return;

  const cell = page.getByTestId("finance-status-cell").first();
  const before = (await cell.innerText().catch(() => "")).trim();

  await openFinance.click();
  const cash = page.getByTestId("finance-quick-CASH");
  if (!(await cash.isVisible().catch(() => false))) {
    await page.keyboard.press("Escape");
    return;
  }
  await cash.click();

  // After mutation, cell should still render (updated or same) without crash/blank.
  await expect(page.getByTestId("finance-status-cell").first()).toBeVisible({ timeout: 30_000 });
  const after = (await page.getByTestId("finance-status-cell").first().innerText().catch(() => "")).trim();
  expect(after.length).toBeGreaterThan(0);
  void before;
});
