/**
 * Task 35 — ops eligibility section visibility and authorized form surface.
 */
import { expect, test } from "@playwright/test";
import { credsFromEnv, gotoNav, loginAs } from "./ops-helpers";

test("Task 35: owner sees eligibility list and upsert surface when mappings exist", async ({ page }) => {
  await loginAs(page, credsFromEnv("OWNER"), "owner");
  await gotoNav(page, "پیکربندی عملیات", "ops-page");
  await expect(page.getByTestId("ops-eligibility")).toBeVisible({ timeout: 30_000 });
  const form = page.getByTestId("ops-elig-form");
  const empty = page.getByTestId("ops-elig-empty-hint");
  await expect(form.or(empty)).toBeVisible();
  if (await form.isVisible()) {
    await expect(page.getByTestId("ops-elig-mapping")).toBeVisible();
    await expect(page.getByTestId("ops-elig-service")).toBeVisible();
    await expect(page.getByTestId("ops-elig-submit")).toBeVisible();
  }
  await expect(page.getByTestId("synthetic-reminders-health")).toBeVisible();
});
