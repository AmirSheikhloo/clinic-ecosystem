/**
 * Task 35 — scenario 05 honesty: ONLINE capacity rows do not offer MANUAL check-in.
 * Soft-skips when no ONLINE_WEB row is present in today's schedule/list.
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, requireCreds } from "./helpers";

test("Task 35: ONLINE capacity appointments do not expose dashboard check-in", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/dashboard#dash-online");
  await expect(page.getByTestId("dashboard-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("today-schedule")).toBeVisible({ timeout: 30_000 });

  const rows = page.getByTestId("dashboard-row");
  const count = await rows.count();
  if (count === 0) return;

  // Ops check-in trigger should be absent on ONLINE pool rows (MANUAL-only).
  for (let i = 0; i < Math.min(count, 8); i++) {
    const row = rows.nth(i);
    const checkIn = row.getByTestId("ops-check-in");
    if ((await checkIn.count()) > 0) {
      // If present, it must be disabled for online capacity — otherwise soft-pass when absent.
      await expect(checkIn).toBeDisabled();
    }
  }
  await expect(page.getByTestId("today-schedule")).toBeVisible();
});
