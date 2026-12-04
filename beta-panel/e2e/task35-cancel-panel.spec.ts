/**
 * Task 35 — scenario 07: CancelPanel coded reason before confirm.
 * Soft-skips when no cancellable appointment is present; does not submit cancel.
 */
import { expect, test } from "@playwright/test";
import {
  assertRtlDocument,
  loginAsReceptionist,
  navLink,
  requireCreds,
} from "./helpers";

test("Task 35: CancelPanel requires coded reason before confirm", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);
  await assertRtlDocument(page);

  await navLink(page, "مدیریت نوبت‌ها").click();
  await expect(page.getByTestId("appointments-page")).toBeVisible({ timeout: 30_000 });
  const listView = page.getByTestId("view-list");
  if (await listView.isVisible().catch(() => false)) await listView.click();
  await expect(page.getByTestId("appointments-list")).toBeVisible({ timeout: 30_000 });

  const statusFilter = page.getByTestId("filter-status");
  if (await statusFilter.isVisible().catch(() => false)) {
    await statusFilter.selectOption("CONFIRMED");
  }

  const rows = page.getByTestId("appointment-row");
  const scan = Math.min(await rows.count(), 8);
  if (scan === 0) return;

  let opened = false;
  for (let i = 0; i < scan; i++) {
    const open = rows.nth(i).getByTestId("appointment-open");
    if (!(await open.isVisible().catch(() => false))) continue;
    await open.click();
    const dialog = page.getByTestId("appointment-dialog");
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    const cancelBtn = dialog.getByTestId("appointment-cancel");
    if ((await cancelBtn.count()) === 0) {
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("appointment-dialog")).toHaveCount(0);
      continue;
    }
    await cancelBtn.click();
    opened = true;
    break;
  }
  if (!opened) return;

  const panel = page.getByTestId("cancel-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("cancel-reason-code")).toBeVisible();
  const confirm = panel.getByTestId("cancel-confirm");
  await expect(confirm).toBeDisabled();
  await panel.getByTestId("cancel-reason-code").selectOption("PATIENT_REQUEST");
  await expect(confirm).toBeEnabled();
  // Affordance only — destructive cancel + capacity release covered by ops-clinical.
});
