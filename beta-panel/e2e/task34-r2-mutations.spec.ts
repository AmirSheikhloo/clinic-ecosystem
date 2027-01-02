import { nameSuffix } from "./ops-helpers";
/**
 * Task 34 R2 — mutation-focused Playwright E2E (synthetic preview only).
 * Prefer persisted state changes over mere visibility.
 */
import { expect, test, type Page } from "@playwright/test";
import { assertHttpOnlySession } from "./helpers";
import {
  RUN,
  acknowledgeIfAsked,
  bff,
  deskBook,
  deskRegisterPatient,
  gotoNav,
  pickComboboxOption,
  tehranSlot,
} from "./ops-helpers";
import { fillJalaliDateTime } from "./jalali-helpers";
import { tehranTodayYmd } from "../lib/tehran";

// Independent tests so a teardown flake on one does not skip the rest.
test.describe.configure({ mode: "default" });
test.use({ video: "off", trace: "off" });

const CSRF = "ce_beta_csrf";
const SESSION = "ce_beta_session";
const DEMO_PASSWORD = process.env.BETA01B_DEMO_PASSWORD || "Clinic123!";

async function primeCsrf(page: Page) {
  await page.goto("/login");
  await expect(page.getByTestId("login-identifier")).toBeVisible({ timeout: 60_000 });
  await page.evaluate(async () => {
    await fetch("/api/auth/csrf", { method: "GET", credentials: "same-origin" });
  });
  await expect
    .poll(async () => (await page.context().cookies()).some((c) => c.name === CSRF && c.value))
    .toBe(true);
}

async function loginDemoAlias(page: Page, alias: string) {
  await primeCsrf(page);
  const selector = page.getByTestId("demo-role-selector");
  if (await selector.isVisible().catch(() => false)) {
    await page.getByTestId(`demo-role-${alias}`).click();
  } else {
    const identifier =
      alias === "receptionist"
        ? process.env.BETA01B_RECEPTIONIST_LOGIN || alias
        : alias === "owner"
          ? process.env.BETA02_OWNER_LOGIN || alias
          : alias === "manager"
            ? process.env.BETA02_MANAGER_LOGIN || alias
            : alias === "clerk"
              ? process.env.BETA01B_UNAUTHORIZED_LOGIN || alias
              : alias;
    const pwd =
      process.env.BETA01B_RECEPTIONIST_PASSWORD ||
      process.env.BETA01B_DEMO_PASSWORD ||
      DEMO_PASSWORD;
    await page.getByTestId("login-identifier").fill(identifier);
    await page.getByTestId("login-password").fill(pwd);
    await page.getByTestId("login-submit").click();
  }
  await expect(page).toHaveURL(/\/(dashboard|desk)/, { timeout: 45_000 });
  await expect(page.getByTestId("app-sidebar").or(page.getByTestId("desk-page"))).toBeVisible({
    timeout: 45_000,
  });
  await assertHttpOnlySession(page);
}

async function logout(page: Page) {
  const logoutBtn = page.getByTestId("logout-button");
  if (await logoutBtn.isVisible().catch(() => false)) {
    await logoutBtn.click();
  } else {
    await page.evaluate(async () => {
      const token = decodeURIComponent(
        document.cookie.split("; ").find((c) => c.startsWith("ce_beta_csrf="))?.split("=")[1] ?? "",
      );
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
        headers: { "x-csrf-token": token },
      });
    });
    await page.goto("/login");
  }
  await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
  const cookies = await page.context().cookies();
  const session = cookies.find((c) => c.name === SESSION);
  expect(!session || !session.value).toBeTruthy();
}

test("R2-MUT-01 receptionist books, checks out, persists after reload", async ({ page }) => {
  test.setTimeout(300_000);
  const first = "MutRTwo";
  const last = `Ck${nameSuffix(RUN)}`;
  const slot = tehranSlot(3, 17);

  await loginDemoAlias(page, "receptionist");
  await page.goto("/desk?printDiagnostics=1");
  await expect(page.getByTestId("desk-page")).toBeVisible({ timeout: 45_000 });

  await deskRegisterPatient(page, first, last);
  await deskBook(page, slot);
  await acknowledgeIfAsked(page);
  const status = page.getByTestId("desk-status");
  await expect(status).toContainText(/نوبت ثبت شد|تأیید تداخل|گروه پذیرش/, { timeout: 45_000 });
  const statusText = await status.innerText();
  const idMatch = statusText.match(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
  );
  expect(idMatch, "appointment id must appear after booking").toBeTruthy();
  const appointmentId = idMatch![0];

  // Queue a billable line then mutate via cashier checkout (synthetic CASH only).
  const service = process.env.BETA01B_SERVICE_NAME || "Tenant A Consultation";
  const resourceName = process.env.BETA01B_RESOURCE_NAME || "Room Alpha";
  await page.getByTestId("desk-goto-review").click();
  await expect(page.getByTestId("desk-review-confirm")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await pickComboboxOption(page, "service-select", service);
  const advanced=page.getByTestId("desk-advanced-toggle");
  await expect(advanced).toBeVisible();
  if(await advanced.getAttribute("aria-expanded")!=="true")await advanced.click();
  await expect(advanced).toHaveAttribute("aria-expanded","true");
  await expect(page.getByTestId("resource-fieldset")).toBeEnabled({ timeout: 30_000 });
  const resource = page.getByTestId("resource-option").filter({ hasText: resourceName });
  await resource.locator('input[type="checkbox"]').check();
  await page.getByTestId("desk-details-done").click();
  await fillJalaliDateTime(page, "appointment-start", tehranSlot(5, 18));
  await expect(page.getByTestId("add-service-line")).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("add-service-line").click();
  await expect(page.getByTestId("invoice-lines").getByTestId("invoice-line").first()).toBeVisible({
    timeout: 15_000,
  });

  await expect(page.getByTestId("cashier-checkout")).toHaveCount(0);
  await page.getByTestId("desk-goto-review").click();
  await page.getByTestId("desk-booking-options").click();
  await page.getByTestId("desk-review-confirm").click();
  // The second booking may overlap the dense synthetic calendar.
  const reviewOverlap = page.getByTestId("overlap-dialog");
  const reviewCheckout = page.getByTestId("desk-status");
  await expect(reviewOverlap.or(reviewCheckout)).toBeVisible({ timeout: 45_000 });
  if (await reviewOverlap.isVisible()) {
    await page.getByTestId("overlap-confirm").click();
  }
  await expect(page.getByTestId("desk-stage-booking")).toBeVisible();
  // The queued line is deliberately a second appointment at a different time.
  // A one-line group is rendered as a single booking confirmation.
  await expect(status).toContainText(/نوبت.*ثبت شد|گروه پذیرش.*ثبت شد/);
  const groupIds = (await status.innerText()).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? [];
  expect(groupIds).toHaveLength(1);
  const secondAppointmentId = groupIds[0];
  expect(secondAppointmentId).not.toBe(appointmentId);

  await page.getByTestId("desk-goto-review").click();
  await page.getByTestId("visit-method-none").getByRole("button").click();
  await page.getByRole("option",{name:"نقدی",exact:true}).click();
  await page.getByTestId("cashier-checkout").click();
  await expect(page.getByTestId("cashier-result").or(page.getByTestId("cashier-error"))).toBeVisible({
    timeout: 45_000,
  });
  if (await page.getByTestId("cashier-error").isVisible()) {
    throw new Error(`cashier checkout failed: ${await page.getByTestId("cashier-error").innerText()}`);
  }
  const invoiceText = await page.getByTestId("cashier-result").innerText();
  expect(invoiceText).toMatch(/تسویه شد|پرداخت نشده|دریافت شد/);
  await page.getByTestId("reopen-invoice").click();
  await page.getByTestId("printer-diagnostics").click();

  // Real checkout produces a UUID invoice; read history without implying hardware printing.
  const printHistory = page.getByRole("region", { name: "تاریخچه چاپ" });
  await expect(printHistory).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("printer-history-empty").or(page.getByTestId("printer-server-history"))).toBeVisible({ timeout: 15_000 });
  const historyRoute = "**/api/v1/finance/invoices/*/print-jobs";
  await page.route(historyRoute, (route) => route.fulfill({ status: 503, json: { error: "test_print_history_failure" } }));
  await page.getByTestId("printer-history-refresh").click();
  await expect(page.getByTestId("printer-history-error")).toBeVisible();
  await expect(page.getByTestId("printer-history-empty")).toHaveCount(0);
  await page.unroute(historyRoute);
  await page.getByTestId("printer-history-refresh").click();
  await expect(page.getByTestId("printer-history-empty").or(page.getByTestId("printer-server-history"))).toBeVisible({ timeout: 15_000 });

  // A real synthetic spool persists server history, with no hardware claim.
  await page.getByTestId("printer-name").fill("Simulated Thermal E2E");
  await page.getByTestId("printer-test").click();
  await expect(page.getByTestId("printer-status")).toContainText("چاپ آزمایشی موفق");
  await expect(page.getByTestId("printer-reprint")).toBeDisabled();

  // A failed authoritative snapshot must not silently print client draft values.
  const snapshotRoute = "**/api/v1/finance/invoices/*/print-snapshot";
  await page.route(snapshotRoute, (route) => route.fulfill({ status: 503, json: { error: "ops_schema_unavailable" } }));
  await page.getByTestId("printer-print").click();
  await expect(page.getByTestId("printer-error")).toBeVisible();
  await expect(page.getByTestId("printer-status")).toHaveCount(0);
  await expect(page.getByTestId("printer-reprint")).toBeDisabled();
  await page.unroute(snapshotRoute);

  async function printAndRequirePersistence(testId: string) {
    const responsePromise = page.waitForResponse((response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === "/api/v1/finance/print-jobs",
      { timeout: 30_000 },
    );
    await page.getByTestId(testId).click();
    const response = await responsePromise;
    const payload = await response.json().catch(() => ({}));
    expect(response.ok(), `print persistence HTTP ${response.status()} code=${payload.error ?? payload.detail?.error ?? "unknown"}`).toBe(true);
    expect(payload.finance_mutated).toBe(false);
    expect(payload.hardware_claim).toBe("none");
    await expect(page.getByTestId("printer-persistence-warning")).toHaveCount(0);
    await expect(page.getByTestId("printer-status")).toContainText("سرور", { timeout: 15_000 });
    return payload.id as string;
  }
  const receiptJobId = await printAndRequirePersistence("printer-print");
  await expect(page.getByTestId("printer-server-history")).toContainText("رسید", { timeout: 15_000 });
  const reprintJobId = await printAndRequirePersistence("printer-reprint");
  expect(reprintJobId).not.toBe(receiptJobId);
  await expect(page.getByTestId("printer-server-history")).toContainText("چاپ مجدد", { timeout: 15_000 });

  // Changing the selected printer/width must require re-enrollment.
  await page.getByTestId("printer-width").getByRole("button").click();
  await page.getByTestId("printer-width-panel").getByRole("option", { name: "58 میلی‌متر" }).click();
  await expect(page.getByTestId("printer-print")).toBeDisabled();
  await expect(page.getByTestId("printer-reprint")).toBeDisabled();

  // Persist after reload: both independently booked appointments must exist exactly once.
  await page.reload();
  await expect(page.getByTestId("desk-page")).toBeVisible({ timeout: 45_000 });
  await gotoNav(page, "مدیریت نوبت‌ها", "appointments-page");
  await page.getByTestId("list-search").fill(last);
  const patientRows = page.getByTestId("appointment-row").filter({ hasText: last });
  await expect(patientRows).toHaveCount(2, { timeout: 30_000 });
  for (const id of [appointmentId, secondAppointmentId]) {
    const row = patientRows.and(page.locator(`[data-row-key="${id}"]`));
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(first);
  }

  // API-backed confirmation via BFF helper (management list).
  const ymd = tehranTodayYmd();
  const start = new Date(`${ymd}T00:00:00+03:30`).toISOString();
  const end = new Date(`${ymd}T23:59:59+03:30`).toISOString();
  const qs = new URLSearchParams({
    start_at_utc: start,
    end_at_utc: end,
    q: last,
    limit: "50",
    offset: "0",
  });
  const listed = await bff(page, "GET", `/api/v1/appointments/management?${qs}`);
  expect(listed.status, JSON.stringify(listed.body)).toBe(200);
  const persisted = listed.body?.items as {appointment_id:string}[];
  expect(persisted.map(row => row.appointment_id).sort()).toEqual([appointmentId, secondAppointmentId].sort());
});

test("R2-MUT-02 demo role switch clears session and changes permissions", async ({ page }) => {
  test.setTimeout(180_000);
  await loginDemoAlias(page, "receptionist");
  await page.goto("/desk");
  await expect(page.getByTestId("desk-page")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTestId("desk-boot-error")).toHaveCount(0);
  const before = (await page.context().cookies()).find((c) => c.name === SESSION)?.value;
  expect(before && before.length > 20).toBeTruthy();

  await logout(page);

  await loginDemoAlias(page, "clerk");
  const after = (await page.context().cookies()).find((c) => c.name === SESSION)?.value;
  expect(after && after !== before).toBeTruthy();

  await page.goto("/desk");
  await expect(page.getByTestId("desk-boot-error").or(page.getByTestId("desk-page"))).toBeVisible({
    timeout: 45_000,
  });
  if (await page.getByTestId("desk-boot-error").isVisible()) {
    const boot = await page.getByTestId("desk-boot-error").innerText();
    expect(boot.length).toBeGreaterThan(0);
  } else {
    await expect(page.getByTestId("cashier-checkout")).toHaveCount(0);
  }

  await logout(page);
  await loginDemoAlias(page, "owner");
  await page.goto("/dashboard");
  await expect(page.getByTestId("dashboard-page")).toBeVisible({ timeout: 45_000 });
  const composition = await page.getByTestId("dashboard-page").getAttribute("data-dashboard");
  expect(["management", "operational"]).toContain(composition);
  if (composition === "management") {
    await expect(page.getByTestId("dashboard-count")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("dashboard-staff")).toBeVisible({ timeout: 30_000 });
  }
});

test("R2-MUT-03 dashboard metric filter + page size + finance drawer", async ({ page }) => {
  test.setTimeout(180_000);
  await loginDemoAlias(page, "receptionist");
  await page.goto("/dashboard");
  await expect(page.getByTestId("dashboard-page")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTestId("dashboard-count")).toBeVisible({ timeout: 30_000 });

  await page.getByTestId("dashboard-cancelled").click();
  await expect(page.getByTestId("schedule-title")).toContainText(/لغو/i, {
    timeout: 30_000,
  });
  await expect(page.getByTestId("dashboard-page")).toBeVisible();
  await expect(page.getByTestId("today-schedule")).toBeVisible();
  await expect(page.getByTestId("clear-all-filters")).toBeVisible();
  await page.getByTestId("clear-all-filters").click();
  await expect(page.getByTestId("schedule-title")).toContainText(/امروز/i);

  const pageSize = page.getByTestId("dashboard-day-page-size");
  await expect(pageSize).toBeVisible({ timeout: 15_000 });
  await pageSize.locator("button.ds-select-trigger").click();
  // SelectMenu options are portaled (Floating UI); query from the page, not the trigger root.
  await page.getByTestId("dashboard-day-page-size-select-panel").getByRole("option", { name: "50" }).click();
  await expect(pageSize.locator("button.ds-select-trigger")).toContainText("50");
  await pageSize.locator("button.ds-select-trigger").click();
  await page.getByTestId("dashboard-day-page-size-select-panel").getByRole("option", { name: "10" }).click();
  await expect(pageSize.locator("button.ds-select-trigger")).toContainText("10");

  await expect(page.getByTestId("pagination-footer").getByRole("navigation")).toHaveAttribute("aria-busy", "false");
  const dashFinance = page.getByTestId("dashboard-row")
    .filter({ has: page.locator('[data-finance-tone="unpaid"], [data-finance-tone="partial"], [data-finance-tone="paid"]') })
    .first().getByTestId("dashboard-open-finance");
  await expect(dashFinance).toBeVisible({ timeout: 20_000 });
  await dashFinance.click();
  await expect(page.getByTestId("finance-quick-MORE")).toBeVisible();
  await page.getByTestId("finance-quick-MORE").click();
  const financeDrawer = page
    .getByTestId("appointment-finance-drawer")
    .or(page.getByTestId("finance-drawer"));
  await expect(financeDrawer).toBeVisible({ timeout: 30_000 });
  // Empty state is nested inside finance-drawer-body after PO refinements — do not
  // .or() empty with its parent or Playwright strict mode matches both nodes.
  await expect(
    financeDrawer
      .getByTestId("finance-drawer-body")
      .or(financeDrawer.getByTestId("finance-drawer-invoice")),
  ).toBeVisible({ timeout: 30_000 });
});
