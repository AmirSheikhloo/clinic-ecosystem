/**
 * Task 35 — waiting-room list filter + patient courses list (no AttributeError).
 */
import { expect, test } from "@playwright/test";
import { assertRtlDocument, requireCreds } from "./helpers";
import { bff, credsFromEnv, gotoNav, loginAs } from "./ops-helpers";

test.describe.configure({ mode: "serial" });

test("Task 35: waiting-room filter sets CHECKED_IN for today", async ({ page }) => {
  requireCreds();
  await loginAs(page, credsFromEnv("MANAGER"), "manager");
  await assertRtlDocument(page);
  await page.goto("/appointments?view=list");
  await expect(page.getByTestId("appointments-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("appointments-list")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("waiting-room-filter").click();
  await expect(page.getByTestId("filter-status")).toHaveValue("CHECKED_IN");
  await expect(page).toHaveURL(/status=CHECKED_IN/);
  await page.getByTestId("filter-capacity-pool").selectOption("MANUAL");
  await expect(page).toHaveURL(/pool=MANUAL/);
  await page.getByTestId("filter-booking-channel").selectOption("MANUAL_STAFF");
  await expect(page).toHaveURL(/channel=MANUAL_STAFF/);
});

test("Task 35: patient courses list returns 200 after profile open", async ({ page }) => {
  requireCreds();
  await loginAs(page, credsFromEnv("MANAGER"), "manager");
  await gotoNav(page, "بیماران", "patients-page");
  await page.getByTestId("patients-search-query").fill("Alpha");
  await page.getByTestId("patients-search-submit").click();
  const row = page.getByTestId("patients-result-row").first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.getByTestId("patients-open-profile").click();
  await expect(page.getByTestId("patient-profile-page")).toBeVisible({ timeout: 20_000 });
  const match = page.url().match(/\/patients\/([^/?#]+)/);
  expect(match?.[1]).toBeTruthy();
  const courses = await bff(page, "GET", `/api/v1/courses/patients/${match![1]}`);
  expect(courses.status).toBe(200);
  expect(courses.body).toBeTruthy();
  expect(Array.isArray((courses.body as { items?: unknown }).items)).toBe(true);
  const panel = page.getByTestId("patient-courses-panel");
  if (await panel.isVisible().catch(() => false)) {
    await expect(panel.getByText(/بارگذاری دوره‌های درمان ناموفق/)).toHaveCount(0);
  }
});
