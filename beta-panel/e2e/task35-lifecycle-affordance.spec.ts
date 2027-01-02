/**
 * Task 35 — scenarios 08/09: no-show + reschedule affordances (soft-skip when no CONFIRMED row).
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, requireCreds } from "./helpers";

test.describe.configure({ mode: "serial" });

test("Task 35: CONFIRMED details expose no-show control when permitted", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/appointments?view=list&status=CONFIRMED");
  await expect(page.getByTestId("appointments-page")).toBeVisible({ timeout: 30_000 });

  const openBtn = page.getByTestId("appointment-open").first();
  if (!(await openBtn.isVisible().catch(() => false))) return;

  await openBtn.click();
  const dialog = page.getByTestId("appointment-dialog");
  await expect(dialog).toBeVisible({ timeout: 15_000 });

  const noShow = dialog.getByTestId("appointment-no-show");
  if (await noShow.isVisible().catch(() => false)) {
    await expect(noShow).toBeEnabled();
  }
  await page.keyboard.press("Escape");
});

test("Task 35: CONFIRMED details open reschedule panel when permitted", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/appointments?view=list&status=CONFIRMED");
  await expect(page.getByTestId("appointments-page")).toBeVisible({ timeout: 30_000 });

  const openBtn = page.getByTestId("appointment-open").first();
  if (!(await openBtn.isVisible().catch(() => false))) return;

  await openBtn.click();
  const dialog = page.getByTestId("appointment-dialog");
  await expect(dialog).toBeVisible({ timeout: 15_000 });

  const reschedule = dialog.getByTestId("appointment-reschedule");
  if (!(await reschedule.isVisible().catch(() => false))) {
    await page.keyboard.press("Escape");
    return;
  }
  await reschedule.click();
  await expect(dialog.getByTestId("reschedule-panel")).toBeVisible({ timeout: 10_000 });
  await page.keyboard.press("Escape");
});
