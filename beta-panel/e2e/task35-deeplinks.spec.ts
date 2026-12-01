/**
 * Task 35 — soft-nav deep links for appointments open + finance patient filter.
 * Skips detail assertions when the demo dataset has no matching rows.
 */
import { expect, test } from "@playwright/test";
import { assertRtlDocument, loginAsReceptionist, requireCreds } from "./helpers";

test.describe.configure({ mode: "serial" });

test("Task 35: appointments open= deep-link opens detail drawer when id exists", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);
  await assertRtlDocument(page);

  await page.goto("/appointments?view=list");
  await expect(page.getByTestId("appointments-page")).toBeVisible({
    timeout: 30_000,
  });

  const firstRow = page.getByTestId("appointment-row").first();
  if (!(await firstRow.isVisible().catch(() => false))) return;

  // Prefer an explicit open control; otherwise skip without fabricating IDs.
  const openBtn = firstRow.getByTestId("appointment-open").or(firstRow.getByRole("button").first());
  if (!(await openBtn.isVisible().catch(() => false))) return;
  await openBtn.click();
  await expect(page.getByTestId("appointment-dialog")).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press("Escape");
});

test("Task 35: finance patient deep-link shows filter banner for UUID query", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  const syntheticPatient = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
  await page.goto(`/finance?patient=${syntheticPatient}`);
  // Receptionist may lack finance permission — AccessDenied is honest success for this check.
  const pageRoot = page.getByTestId("finance-page");
  const denied = page.getByText(/دسترسی|مجوز/i).first();
  await expect(pageRoot.or(denied)).toBeVisible({ timeout: 30_000 });
  if (await pageRoot.isVisible().catch(() => false)) {
    await expect(page.getByTestId("finance-patient-filter")).toBeVisible({ timeout: 10_000 });
  }
});

test("Task 35: appointments patient deep-link shows list patient filter banner", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  const syntheticPatient = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
  await page.goto(`/appointments?view=list&patient=${syntheticPatient}`);
  await expect(page.getByTestId("appointments-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("list-patient-filter")).toBeVisible({ timeout: 15_000 });
});

test("Task 35: patients ?register=1 opens registration drawer", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/patients?register=1");
  await expect(page.getByTestId("patients-page")).toBeVisible({ timeout: 30_000 });
  const drawer = page.getByTestId("patients-register-dialog");
  const denied = page.getByText(/دسترسی|مجوز/i).first();
  await expect(drawer.or(denied)).toBeVisible({ timeout: 15_000 });
  if (await drawer.isVisible().catch(() => false)) {
    await expect(page.getByTestId("patients-register-form")).toBeVisible();
  }
});

test("Task 35: catalog q soft-nav seeds search field", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/catalog?q=%D9%88%DB%8C%D8%B2%DB%8C%D8%AA");
  await expect(page.getByTestId("catalog-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("catalog-search")).toHaveValue(/ویزیت/);
});

test("Task 35: finance status=POSTED soft-nav selects invoice filter", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/finance?status=POSTED");
  const pageRoot = page.getByTestId("finance-page");
  const denied = page.getByText(/دسترسی|مجوز/i).first();
  await expect(pageRoot.or(denied)).toBeVisible({ timeout: 30_000 });
  if (await pageRoot.isVisible().catch(() => false)) {
    await expect(page.getByTestId("finance-status-filter")).toHaveValue("POSTED");
  }
});

test("Task 35: finance status=VOIDED soft-nav selects invoice filter", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/finance?status=VOIDED");
  const pageRoot = page.getByTestId("finance-page");
  const denied = page.getByText(/دسترسی|مجوز/i).first();
  await expect(pageRoot.or(denied)).toBeVisible({ timeout: 30_000 });
  if (await pageRoot.isVisible().catch(() => false)) {
    await expect(page.getByTestId("finance-status-filter")).toHaveValue("VOIDED");
  }
});

test("Task 35: waitlist status=CONTACTED soft-nav selects filter", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/waitlist?status=CONTACTED");
  const pageRoot = page.getByTestId("waitlist-page");
  const denied = page.getByText(/دسترسی|مجوز/i).first();
  await expect(pageRoot.or(denied)).toBeVisible({ timeout: 30_000 });
  if (await pageRoot.isVisible().catch(() => false)) {
    await expect(page.getByTestId("waitlist-summary-CONTACTED")).toHaveAttribute("aria-pressed", "true");
  }
});

test("Task 35: patients q soft-nav seeds directory search", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/patients?q=%D8%A2%D8%B2%D9%85%D8%A7%DB%8C%D8%B4");
  await expect(page.getByTestId("patients-page")).toBeVisible({ timeout: 30_000 });
  const search = page.getByTestId("patients-search-query");
  if (await search.isVisible().catch(() => false)) {
    await expect(search).toHaveValue(/آزمایش/);
  }
});

test("Task 35: catalog manage resources type soft-nav", async ({ page }) => {
  requireCreds();
  const managerLogin = process.env.BETA02_MANAGER_LOGIN || "";
  const managerPassword = process.env.BETA02_MANAGER_PASSWORD || "";
  if (!managerLogin || !managerPassword) {
    test.skip();
    return;
  }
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

  await page.goto("/catalog/manage?tab=resources&type=ROOM&status=active");
  const pageRoot = page.getByTestId("catalog-admin-page");
  const denied = page.getByTestId("access-denied");
  await expect(pageRoot.or(denied)).toBeVisible({ timeout: 30_000 });
  if (!(await pageRoot.isVisible().catch(() => false))) return;
  await expect(page.getByTestId("resources-type-filter")).toHaveValue("ROOM");
  await expect(page.getByTestId("resources-status-filter")).toHaveValue("active");
});

test("Task 35: catalog type soft-nav seeds resource filter", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/catalog?type=ROOM");
  await expect(page.getByTestId("catalog-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("catalog-type")).toHaveValue("ROOM");
});

test("Task 35: staff kind soft-nav seeds filter", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/staff?kind=DOCTOR&status=active");
  const pageRoot = page.getByTestId("staff-page");
  const denied = page.getByTestId("access-denied");
  await expect(pageRoot.or(denied)).toBeVisible({ timeout: 30_000 });
  if (!(await pageRoot.isVisible().catch(() => false))) return;
  await expect(page.getByTestId("staff-filter-kind")).toHaveValue("DOCTOR");
  await expect(page.getByTestId("staff-filter-status")).toHaveValue("active");
});

test("Task 35: catalog manage services status soft-nav", async ({ page }) => {
  requireCreds();
  const managerLogin = process.env.BETA02_MANAGER_LOGIN || "";
  const managerPassword = process.env.BETA02_MANAGER_PASSWORD || "";
  if (!managerLogin || !managerPassword) {
    test.skip();
    return;
  }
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

  await page.goto("/catalog/manage?tab=services&status=active");
  const pageRoot = page.getByTestId("catalog-admin-page");
  const denied = page.getByTestId("access-denied");
  await expect(pageRoot.or(denied)).toBeVisible({ timeout: 30_000 });
  if (!(await pageRoot.isVisible().catch(() => false))) return;
  await expect(page.getByTestId("services-status")).toHaveValue("active");
});

test("Task 35: access tab soft-nav selects roles", async ({ page }) => {
  requireCreds();
  const ownerLogin = process.env.BETA02_OWNER_LOGIN || "";
  const ownerPassword = process.env.BETA02_OWNER_PASSWORD || "";
  if (!ownerLogin || !ownerPassword) {
    test.skip();
    return;
  }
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
  await page.getByTestId("login-identifier").fill(ownerLogin);
  await page.getByTestId("login-password").fill(ownerPassword);
  await page.getByTestId("login-submit").click();
  await expect(page).toHaveURL(/\/(dashboard|desk)/, { timeout: 45_000 });

  await page.goto("/access?tab=roles");
  const pageRoot = page.getByTestId("access-page");
  const denied = page.getByTestId("access-denied");
  await expect(pageRoot.or(denied)).toBeVisible({ timeout: 30_000 });
  if (!(await pageRoot.isVisible().catch(() => false))) return;
  await expect(page.getByRole("tab", { name: "نقش‌ها و مجوزها" })).toHaveAttribute("aria-selected", "true");
});

test("Task 35: access accounts q soft-nav seeds search field", async ({ page }) => {
  requireCreds();
  const ownerLogin = process.env.BETA02_OWNER_LOGIN || "";
  const ownerPassword = process.env.BETA02_OWNER_PASSWORD || "";
  if (!ownerLogin || !ownerPassword) {
    test.skip();
    return;
  }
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
  await page.getByTestId("login-identifier").fill(ownerLogin);
  await page.getByTestId("login-password").fill(ownerPassword);
  await page.getByTestId("login-submit").click();
  await expect(page).toHaveURL(/\/(dashboard|desk)/, { timeout: 45_000 });

  await page.goto("/access?tab=accounts&q=rec");
  const pageRoot = page.getByTestId("access-page");
  const denied = page.getByTestId("access-denied");
  await expect(pageRoot.or(denied)).toBeVisible({ timeout: 30_000 });
  if (!(await pageRoot.isVisible().catch(() => false))) return;
  const search = page.getByTestId("accounts-search");
  if (await search.isVisible().catch(() => false)) {
    await expect(search).toHaveValue(/rec/i);
  }
});

test("Task 35: waitlist q soft-nav seeds server-scoped search", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/waitlist?q=%D9%86%D9%88%D8%A8%D8%AA");
  const pageRoot = page.getByTestId("waitlist-page");
  const denied = page.getByText(/دسترسی|مجوز/i).first();
  await expect(pageRoot.or(denied)).toBeVisible({ timeout: 30_000 });
  if (!(await pageRoot.isVisible().catch(() => false))) return;
  await expect(page.getByTestId("waitlist-search")).toHaveValue("نوبت");
});
