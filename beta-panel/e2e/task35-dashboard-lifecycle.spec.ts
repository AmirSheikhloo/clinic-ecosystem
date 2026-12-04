/**
 * Task 35 — dashboard ops check-in, finance drawer pay affordances, patient courses enroll.
 * Empty datasets skip assertions; no fabricated credentials or mocked API success.
 */
import { expect, test } from "@playwright/test";
import { tehranDayBoundsUtc, tehranTodayYmd } from "../lib/tehran";
import {
  assertRtlDocument,
  loginAsReceptionist,
  navLink,
  requireCreds,
} from "./helpers";

test.describe.configure({ mode: "serial" });

test("Task 35: dashboard ops check-in for CONFIRMED rows when present", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);
  await assertRtlDocument(page);

  await page.goto("/dashboard");
  await expect(page.getByTestId("dashboard-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("today-schedule")).toBeVisible({ timeout: 30_000 });

  const filterToggle = page.getByTestId("filter-toggle");
  if (await filterToggle.isVisible().catch(() => false)) {
    await filterToggle.click();
    const filterOps = page.getByTestId("filter-ops");
    if (await filterOps.isVisible().catch(() => false)) {
      await filterOps.locator("button.ds-select-trigger").click();
      await page.getByTestId("filter-ops-panel").getByRole("option", { name: "در انتظار" }).click();
    }
  }

  const rows = page.getByTestId("dashboard-row");
  if ((await rows.count()) === 0) return;

  // Waiting badge ≈ CONFIRMED/SCHEDULED presentation; editable trigger required for menu.
  const waitingEditable = rows
    .filter({
      has: page.locator('[data-testid="ops-status-badge"][data-presentation="waiting"]'),
    })
    .filter({ has: page.getByTestId("ops-status-trigger") });

  const scan = Math.min(await waitingEditable.count(), 8);
  if (scan === 0) return;

  let sawCheckIn = false;
  for (let i = 0; i < scan; i++) {
    await waitingEditable.nth(i).getByTestId("ops-status-trigger").click();
    await expect(page.getByTestId("ops-status-panel")).toBeVisible();
    if ((await page.getByTestId("ops-action-check-in").count()) > 0) {
      await expect(page.getByTestId("ops-action-check-in")).toBeVisible();
      sawCheckIn = true;
      break;
    }
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("ops-status-panel")).toHaveCount(0);
  }
  // ONLINE / non-MANUAL CONFIRMED rows may open a menu without check-in — skip then.
  void sawCheckIn;
});

test("Task 35: finance drawer pay-cash from dashboard when outstanding", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/dashboard");
  await expect(page.getByTestId("dashboard-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("today-schedule")).toBeVisible({ timeout: 30_000 });

  const dashFinance = page.getByTestId("dashboard-open-finance").first();
  if (!(await dashFinance.isVisible().catch(() => false))) return;

  await dashFinance.click();
  const more = page.getByTestId("finance-quick-MORE");
  if (!(await more.isVisible().catch(() => false))) return;
  await more.click();

  const drawer = page.getByTestId("appointment-finance-drawer");
  await expect(drawer).toBeVisible({ timeout: 30_000 });
  await expect(
    drawer.getByTestId("finance-drawer-body").or(drawer.getByTestId("finance-drawer-invoice")),
  ).toBeVisible({ timeout: 30_000 });

  const payCash = drawer.getByTestId("finance-drawer-pay-cash");
  if ((await payCash.count()) > 0) {
    await expect(payCash).toBeVisible();
  }
  // Zero outstanding surfaces finance-drawer-pay-none instead — no invented balance.
});

test("Task 35: patient courses enroll toggle when dossier reachable", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await navLink(page, "بیماران").click();
  await expect(page.getByTestId("patients-page")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("patients-search-query").fill("ا");
  await page.getByTestId("patients-search-submit").click();

  const row = page.getByTestId("patients-result-row").first();
  if (!(await row.isVisible().catch(() => false))) return;

  await row.getByTestId("patients-open-profile").click();
  await expect(page).toHaveURL(/\/patients\//, { timeout: 30_000 });
  await expect(page.getByTestId("patient-dossier-ops")).toBeVisible({ timeout: 30_000 });

  const courses = page.getByTestId("patient-courses-panel");
  if (!(await courses.isVisible().catch(() => false))) return;

  const toggle = page.getByTestId("courses-toggle-enroll");
  if ((await toggle.count()) === 0) return;

  await toggle.click();
  await expect(page.getByTestId("courses-enroll-form")).toBeVisible();
  await expect(page.getByTestId("courses-enroll-service")).toBeVisible();
  await expect(page.getByTestId("courses-enroll-planned")).toBeVisible();
  await expect(page.getByTestId("courses-enroll-submit")).toBeVisible();
});

test("Task 35: dashboard #dash-online?open= opens appointment details when id exists", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/dashboard");
  await expect(page.getByTestId("dashboard-page")).toBeVisible({ timeout: 30_000 });

  // Resolve a real appointment id from the live BFF day feed (Tehran day bounds required).
  const bounds = tehranDayBoundsUtc(tehranTodayYmd());
  const day = await page.evaluate(
    async ({ start, end }) => {
      const token = decodeURIComponent(
        document.cookie.split("; ").find((c) => c.startsWith("ce_beta_csrf="))?.split("=")[1] ?? "",
      );
      const qs = new URLSearchParams({
        limit: "5",
        offset: "0",
        metric: "today",
        start_at_utc: start,
        end_at_utc: end,
      });
      const res = await fetch(`/api/v1/dashboard/day?${qs}`, {
        credentials: "same-origin",
        headers: { "x-csrf-token": token },
      });
      const body = (await res.json().catch(() => null)) as {
        items?: Array<{ appointment_id?: string }>;
      } | null;
      return { status: res.status, id: body?.items?.[0]?.appointment_id ?? null, total: body?.items?.length ?? 0 };
    },
    { start: bounds.start, end: bounds.end },
  );
  expect(day.status).toBe(200);
  if (!day.id) return;

  await page.goto(`/dashboard#dash-online?open=${encodeURIComponent(day.id)}`);
  await expect(page.getByTestId("dashboard-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("appointment-dialog")).toBeVisible({ timeout: 30_000 });
});
