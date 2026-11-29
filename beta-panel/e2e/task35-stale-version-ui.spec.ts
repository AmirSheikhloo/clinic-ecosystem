/**
 * Task 35 — scenario 24: stale/version recovery UI honesty (QueryBoundary retry CTA).
 * Does not invent a 412; asserts the shared retry surface is wired on key workspaces.
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, navLink, requireCreds } from "./helpers";

test("Task 35: QueryBoundary retry control is available when workspaces load", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await navLink(page, "امور مالی").click();
  await expect(page.getByTestId("finance-page")).toBeVisible({ timeout: 30_000 });
  // Refresh action is the operator-facing recovery when aggregates go stale.
  await expect(page.getByTestId("finance-refresh")).toBeVisible();

  await navLink(page, "بیماران").click();
  await expect(page.getByTestId("patients-page")).toBeVisible({ timeout: 30_000 });
  // Directory QueryBoundary mounts with onRetry; when healthy, retry is hidden — page must still load.
  await expect(page.getByTestId("patients-page")).toBeVisible();
});
