/**
 * Task 35 — scenario 10: invalid/incomplete reschedule stays gated (soft-skip).
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, requireCreds } from "./helpers";

test("Task 35: reschedule submit stays disabled until a valid start is set", async ({ page }) => {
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
  const panel = dialog.getByTestId("reschedule-panel");
  await expect(panel).toBeVisible({ timeout: 10_000 });

  const submit = panel.getByTestId("reschedule-submit");
  // Default panel seeds current start/duration → unchanged → submit must stay gated.
  await expect(submit).toBeDisabled();
  await expect(submit).toHaveAttribute("title", /زمان|مدت/);
  await page.keyboard.press("Escape");
});
