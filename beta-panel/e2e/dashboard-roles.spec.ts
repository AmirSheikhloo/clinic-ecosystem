/** Role-aware dashboard compositions and metric filters (synthetic data). */
import { expect, test } from "@playwright/test";
import { credsFromEnv, loginAs, receptionistCreds } from "./ops-helpers";

test.describe.configure({ mode: "serial" });

test("receptionist sees an operational dashboard without staff/catalog admin metrics", async ({ page }) => {
  await loginAs(page, receptionistCreds(), "receptionist");
  await page.goto("/dashboard");
  await expect(page.getByTestId("dashboard-page")).toHaveAttribute("data-dashboard", "operational");
  await expect(page.getByRole("heading", { name: "میز کار پذیرش" })).toBeVisible();
  await expect(page.getByTestId("dashboard-greeting")).toHaveCount(0);
  // Five operational metric cards; today is non-interactive.
  await expect(page.getByTestId("dashboard-count")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("dashboard-upcoming")).toBeVisible();
  await expect(page.getByTestId("dashboard-needs-status")).toBeVisible();
  await expect(page.getByTestId("dashboard-cancelled")).toBeVisible();
  await expect(page.getByTestId("dashboard-online")).toBeVisible();
  await expect(page.getByTestId("dashboard-count-card")).toHaveAttribute("data-interactive", "false");
  await expect(page.getByTestId("dashboard-staff")).toHaveCount(0);
  await expect(page.getByTestId("dashboard-quick-actions")).toContainText("نوبت‌دهی");
  // Metrics appear above quick actions in the DOM.
  const metricsBox = await page.getByTestId("dashboard-metrics").boundingBox();
  const actionsBox = await page.getByTestId("dashboard-quick-actions").boundingBox();
  expect(metricsBox && actionsBox && metricsBox.y < actionsBox.y).toBeTruthy();
});

test("owner sees management composition with authorized admin metrics", async ({ page }) => {
  await loginAs(page, credsFromEnv("OWNER"), "owner");
  await page.goto("/dashboard");
  await expect(page.getByTestId("dashboard-page")).toHaveAttribute("data-dashboard", "management");
  await expect(page.getByRole("heading", { name: "داشبورد مدیریت" })).toBeVisible();
  await expect(page.getByTestId("dashboard-count")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("dashboard-staff")).toBeVisible();
  await expect(page.getByTestId("dashboard-patients")).toBeVisible();
});

test("metric cards filter the operational day table in place", async ({ page }) => {
  await loginAs(page, receptionistCreds(), "receptionist");
  await page.goto("/dashboard");
  await expect(page.getByTestId("dashboard-cancelled")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("dashboard-cancelled").click();
  await expect(page.getByTestId("schedule-title")).toContainText("لغوشده");
  await expect(page.getByTestId("clear-all-filters")).toBeVisible();
  await expect(page.getByTestId("active-metric-chip")).toHaveCount(0);
  await expect(page).toHaveURL(/\/dashboard/);
  await page.getByTestId("dashboard-upcoming").click();
  await expect(page.getByTestId("schedule-title")).toContainText("پیش رو");
  await page.getByTestId("clear-all-filters").click();
  await expect(page.getByTestId("schedule-title")).toContainText("امروز");
  await expect(page.getByTestId("clear-all-filters")).toHaveCount(0);
});

test("patient search quick action opens the patients workspace", async ({ page }) => {
  await loginAs(page, receptionistCreds(), "receptionist");
  await page.goto("/dashboard");
  await page.getByRole("link", { name: /جستجوی بیمار/ }).click();
  await expect(page.getByTestId("patients-page")).toBeVisible({ timeout: 20_000 });
});

test("top bar shows full Jalali clock and Persian account without email job line", async ({ page }) => {
  await loginAs(page, receptionistCreds(), "receptionist");
  await page.goto("/dashboard");
  const clock = page.getByTestId("tehran-clock");
  await expect(clock).toBeVisible();
  const clockBox = (await clock.boundingBox())!;
  const bar = (await page.getByTestId("app-topbar").boundingBox())!;
  expect(Math.abs(clockBox.x + clockBox.width / 2 - bar.x - bar.width / 2)).toBeLessThanOrEqual(1);
  await expect(clock).not.toContainText("به وقت تهران");
  await expect(clock).toContainText("·");
  await expect(page.getByTestId("account-job-title")).toBeVisible();
  await expect(page.getByTestId("account-job-title")).not.toContainText("@");
  await expect(page.getByTestId("notification-bell")).toBeVisible();
});

test("advanced filters open with animation surface and clear-all resets", async ({ page }) => {
  await loginAs(page, receptionistCreds(), "receptionist");
  await page.goto("/dashboard");
  await expect(page.getByTestId("filter-toggle")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("filter-toggle").click();
  await expect(page.getByTestId("advanced-filters")).toHaveClass(/is-open/);
  await expect(page.getByTestId("filter-national-id")).toBeVisible();
  await expect(page.getByTestId("filter-phone")).toBeVisible();
  await expect(page.getByTestId("filter-gender")).toBeVisible();
  const timeRange = page.getByTestId("filter-time").getByRole("button");
  await timeRange.click();
  await page.getByTestId("filter-time-from-hour").fill("۱۳");
  await page.getByTestId("filter-time-from-minute").fill("۳۰");
  await page.getByTestId("filter-time-to-hour").fill("10");
  await page.getByTestId("filter-time-to-minute").fill("00");
  await expect(page.getByTestId("filter-time-from-hour")).toHaveValue("13");
  await expect(page.getByRole("button", { name: "اعمال بازه" })).toBeDisabled();
  await page.getByTestId("filter-time-to-hour").fill("25");
  await expect(page.getByRole("button", { name: "اعمال بازه" })).toBeDisabled();
  await page.getByTestId("filter-time-to-hour").fill("16");
  await page.getByRole("button", { name: "اعمال بازه" }).click();
  await expect(timeRange).toContainText("13:30");
  await page.getByTestId("filter-patient-name").fill("سارا");
  await expect(page.getByTestId("clear-all-filters")).toBeVisible();
  await page.getByTestId("clear-all-filters").click();
  await expect(page.getByTestId("filter-patient-name")).toHaveValue("");
  await expect(timeRange).toContainText("همه ساعت‌ها");
  await page.getByTestId("filter-toggle").click();
  await expect(page.getByTestId("advanced-filters")).toHaveAttribute("inert", "");
  await expect.poll(async () => (await page.getByTestId("advanced-filters").boundingBox())?.height).toBeLessThan(2);
});

test("finance status opens Persian quick popover not English drawer first", async ({ page }) => {
  await loginAs(page, receptionistCreds(), "receptionist");
  await page.goto("/dashboard");
  await expect(page.getByTestId("today-schedule")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("dashboard-row").first()).toBeVisible({ timeout: 30_000 });
  const unpaid = page.getByTestId("dashboard-row").filter({hasText: "پرداخت‌نشده"}).first();
  const trigger = unpaid.getByTestId("dashboard-open-finance");
  await expect(trigger).toBeVisible({ timeout: 30_000 });
  await trigger.click();
  // Root popover wrappers exist for every editable row; assert the open panel actions.
  await expect(page.getByTestId("finance-quick-CASH")).toBeVisible();
  await expect(page.getByTestId("finance-quick-CASH")).toContainText("نقدی");
  await expect(page.getByTestId("finance-quick-POS")).toContainText("کارت‌خوان");
  await expect(page.getByTestId("appointment-finance-drawer")).toHaveCount(0);
});


test("PO dashboard UI: short search hint and no stale second selected page size", async ({ page }) => {
  await loginAs(page, receptionistCreds(), "receptionist");
  await page.goto("/dashboard");
  await expect(page.getByTestId("dashboard-row").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("dashboard-day-search")).toHaveAttribute("placeholder", "نام، تماس یا کد ملی");
  const select = page.getByTestId("dashboard-day-page-size-select");
  await select.getByRole("button").click();
  const panel = page.getByTestId("dashboard-day-page-size-select-panel");
  await expect(panel).toBeVisible();
  await expect(panel.locator('[aria-selected="true"]')).toHaveCount(1);
  const unselected = panel.locator('[role="option"][aria-selected="false"]').first();
  await unselected.hover();
  await page.mouse.move(0, 0);
  await expect(unselected).not.toHaveClass(/is-active|is-selected/);
  await expect(unselected).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(panel.locator('[aria-selected="true"]')).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
});
