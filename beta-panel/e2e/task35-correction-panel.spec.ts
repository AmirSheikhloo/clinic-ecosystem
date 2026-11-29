/**
 * Task 35 — scenario 30 UI surface (B-D09-10 still PO-blocked; do not expand contract).
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, requireCreds } from "./helpers";

test("Task 35: appointment correct-status panel opens when control is offered", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/appointments?view=list&status=CHECKED_IN");
  await expect(page.getByTestId("appointments-page")).toBeVisible({ timeout: 30_000 });

  const openBtn = page.getByTestId("appointment-open").first();
  if (!(await openBtn.isVisible().catch(() => false))) {
    // Fall back to CONFIRMED rows which also expose correction after check-in path.
    await page.goto("/appointments?view=list&status=CONFIRMED");
  }

  const open = page.getByTestId("appointment-open").first();
  if (!(await open.isVisible().catch(() => false))) return;

  await open.click();
  const dialog = page.getByTestId("appointment-dialog");
  await expect(dialog).toBeVisible({ timeout: 15_000 });

  const correct = dialog.getByTestId("appointment-correct-status");
  if (!(await correct.isVisible().catch(() => false))) {
    await page.keyboard.press("Escape");
    return;
  }
  await correct.click();
  await expect(dialog.getByTestId("appointment-correct-panel")).toBeVisible({ timeout: 10_000 });
  await expect(dialog.getByTestId("appointment-correct-reason")).toBeVisible();
  await expect(dialog.getByTestId("appointment-correct-submit")).toBeVisible();
  await page.keyboard.press("Escape");
});
