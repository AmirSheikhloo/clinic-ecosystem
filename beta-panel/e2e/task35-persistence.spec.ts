/**
 * Task 35 — soft-nav/filter persistence after browser reload.
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, requireCreds } from "./helpers";

test.describe.configure({ mode: "serial" });

test("Task 35: finance status filter survives reload", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/finance?status=POSTED");
  const pageRoot = page.getByTestId("finance-page");
  const denied = page.getByTestId("access-denied");
  await expect(pageRoot.or(denied)).toBeVisible({ timeout: 30_000 });
  if (!(await pageRoot.isVisible().catch(() => false))) return;

  await expect(page.getByTestId("finance-status-filter")).toHaveValue("POSTED");
  await page.reload();
  await expect(page.getByTestId("finance-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("finance-status-filter")).toHaveValue("POSTED");
});

test("Task 35: waitlist status filter survives reload", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/waitlist?status=CONTACTED");
  const pageRoot = page.getByTestId("waitlist-page");
  const denied = page.getByTestId("access-denied");
  await expect(pageRoot.or(denied)).toBeVisible({ timeout: 30_000 });
  if (!(await pageRoot.isVisible().catch(() => false))) return;

  await expect(page.getByTestId("waitlist-summary-CONTACTED")).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(page.getByTestId("waitlist-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("waitlist-summary-CONTACTED")).toHaveAttribute("aria-pressed", "true");
});

test("Task 35: patients directory q survives reload", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/patients?q=%D8%A2%D8%B2%D9%85%D8%A7%DB%8C%D8%B4");
  await expect(page.getByTestId("patients-page")).toBeVisible({ timeout: 30_000 });
  const search = page.getByTestId("patients-search-query");
  if (!(await search.isVisible().catch(() => false))) return;
  await expect(search).toHaveValue(/آزمایش/);
  await page.reload();
  await expect(page.getByTestId("patients-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("patients-search-query")).toHaveValue(/آزمایش/);
});

test("Task 35: audit target_type soft-nav survives reload", async ({ page }) => {
  requireCreds();
  // Audit is an admin surface — manager when available, else receptionist (AccessDenied is OK).
  const managerLogin = process.env.BETA02_MANAGER_LOGIN || "";
  const managerPassword = process.env.BETA02_MANAGER_PASSWORD || "";
  if (managerLogin && managerPassword) {
    await page.goto("/login");
    await page.evaluate(async () => {
      await fetch("/api/auth/csrf", { method: "GET", credentials: "same-origin" });
    });
    await expect
      .poll(async () => {
        const cookies = await page.context().cookies();
        return cookies.some((c) => c.name === "ce_beta_csrf" && c.value.length > 0);
      })
      .toBe(true);
    await page.getByTestId("login-identifier").fill(managerLogin);
    await page.getByTestId("login-password").fill(managerPassword);
    await page.getByTestId("login-submit").click();
    await expect(page).toHaveURL(/\/(dashboard|desk)/, { timeout: 45_000 });
  } else {
    await loginAsReceptionist(page);
  }

  await page.goto("/audit?target_type=appointment");
  const pageRoot = page.getByTestId("audit-page");
  const denied = page.getByTestId("access-denied");
  await expect(pageRoot.or(denied)).toBeVisible({ timeout: 30_000 });
  if (!(await pageRoot.isVisible().catch(() => false))) return;

  await expect(page.getByTestId("audit-target-filter")).toHaveValue("appointment");
  await page.reload();
  await expect(page.getByTestId("audit-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("audit-target-filter")).toHaveValue("appointment");
});
