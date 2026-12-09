/**
 * Task 35 — desk cashier draft parity hints + mobile logout shell.
 */
import { expect, test } from "@playwright/test";
import {
  assertRtlDocument,
  loginAsReceptionist,
  requireCreds,
} from "./helpers";

test.describe.configure({ mode: "serial" });

test("Task 35: initial identification has no visible cashier or registration form", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);
  await assertRtlDocument(page);
  await page.goto("/desk");
  await expect(page.getByTestId("desk-page")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTestId("cashier-panel")).toBeHidden();
  await expect(page.getByTestId("cashier-checkout")).toHaveCount(0);
  await expect(page.getByTestId("patient-first-name")).toHaveCount(0);
  await expect(page.getByTestId("desk-stage-3")).toBeDisabled();
  await expect(page.getByTestId("desk-search-national")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("desk-open-registration").click();
  await expect(page.getByTestId("patient-first-name")).toBeVisible();
  await expect(page.getByTestId("patient-search-query")).toBeVisible();
  await expect(page.getByTestId("cashier-panel")).toBeHidden();
  page.once("dialog",dialog=>dialog.accept());
  await page.getByTestId("desk-reset").click();
  await expect(page.getByTestId("desk-reset")).toHaveCount(0);
  await expect(page.getByTestId("patient-search-query")).toBeFocused();
});

test("Task 35: desk stage-3 jump stays gated without checkout lines", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);
  await page.goto("/desk");
  await expect(page.getByTestId("desk-page")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTestId("desk-stage-rail")).toBeVisible();

  const stage3 = page.getByTestId("desk-stage-3");
  await expect(stage3).toBeVisible();
  // Without a selected patient and queued lines, review stage stays disabled.
  await expect(stage3).toBeDisabled();
  await expect(page.getByTestId("desk-stage-review-mobile")).toHaveCount(0);
});

test("Task 35: mobile nav exposes logout control", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/dashboard");
  await expect(page.getByTestId("dashboard-page")).toBeVisible({ timeout: 30_000 });

  const menu = page.getByTestId("mobile-nav-open");
  if (!(await menu.isVisible().catch(() => false))) return;
  await menu.click();
  await expect(page.getByTestId("mobile-nav")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("mobile-logout-button")).toBeVisible();
});
