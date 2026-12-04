/**
 * List-first appointment management: book → list → check-in → complete,
 * plus dashboard upcoming rows. Synthetic data only.
 */
import { expect, test } from "@playwright/test";
import {
  RUN,
  acknowledgeIfAsked,
  credsFromEnv,
  deskBook,
  deskRegisterPatient,
  expectToast,
  findAppointmentRow,
  gotoNav,
  loginAs,
  tehranSlot,
} from "./ops-helpers";

test.describe.configure({ mode: "serial" });

test("manager: list workspace check-in and complete; dashboard upcoming stays live", async ({ page }) => {
  await loginAs(page, credsFromEnv("MANAGER"), "manager");
  const first = "LifePat";
  // The numeric substring is a valid checksum when padded and must remain part of the name.
  const suffix = RUN.replace(/\d/g, digit => "abcdefghij"[Number(digit)]);
  const last = `Lc997927${suffix}`;
  const slot = tehranSlot(2, 22);

  await page.goto("/desk");
  await expect(page.getByTestId("desk-page")).toBeVisible({ timeout: 45_000 });
  await deskRegisterPatient(page, first, last);
  await deskBook(page, slot);
  await acknowledgeIfAsked(page);

  await gotoNav(page, "مدیریت نوبت‌ها", "appointments-page");
  await expect(page.getByTestId("appointments-list")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("view-list")).toHaveAttribute("aria-checked", "true");

  const row = await findAppointmentRow(page, last);
  await row.getByTestId("appointment-open").click();

  const dialog = page.getByTestId("appointment-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("appointment-status")).toContainText(/در انتظار|نیازمند تعیین وضعیت/);
  await expect(dialog.getByTestId("appointment-detail").getByText("زمان نوبت:", { exact: true })).toBeVisible();
  for (const label of ["زمان شروع", "زمان پایان", "زمان ثبت", "آخرین تغییر"]) {
    await expect(dialog.getByTestId("appointment-detail").getByText(new RegExp("^" + label + ":?$"))).toHaveCount(0);
  }
  const practitionerLabel = dialog.getByTestId("appointment-allocations").getByText("درمانگر:", { exact: true }).first();
  await expect(practitionerLabel).toBeVisible();
  await expect(practitionerLabel.locator("..")).toContainText(/درمانگر:\s*\S+/);
  await dialog.getByTestId("appointment-check-in").click();
  await expectToast(page, "حضور ثبت شد");
  await expect(page.getByTestId("appointment-dialog")).toHaveCount(0);

  await row.getByTestId("appointment-open").click();
  await expect(dialog.getByTestId("appointment-status")).toContainText("نیازمند تعیین وضعیت");
  await page.mouse.move(0, 0);
  await expect(dialog.getByTestId("appointment-complete")).toHaveCSS("background-color", "rgb(4, 120, 87)");
  await expect(dialog.getByTestId("appointment-cancel")).toHaveCSS("background-color", "rgb(220, 38, 38)");
  await expect(dialog.getByTestId("appointment-correct-status")).toHaveCSS("background-color", "rgb(249, 115, 22)");
  await expect(dialog.getByTestId("appointment-correct-status")).toHaveCSS("color", "rgb(255, 255, 255)");
  const financeAction = dialog.getByTestId("appointment-open-finance");
  if (await financeAction.isVisible()) {
    await expect(financeAction).toHaveCSS("background-color", "rgb(14, 116, 144)");
  }
  // Accidental check-in correction path (distinct from cancel/complete).
  await dialog.getByTestId("appointment-correct-status").click();
  await expect(dialog.getByTestId("appointment-correct-panel")).toBeVisible();
  const targets = dialog.getByTestId("appointment-correct-target");
  if (Date.now() < Date.parse(slot + ":00+03:30")) {
    await targets.getByRole("button").click();
    await page.getByTestId("appointment-correct-target-panel").getByRole("option", { name: "در انتظار", exact: true }).click();
    await dialog.getByTestId("appointment-correct-reason").fill("ثبت حضور اشتباهی");
    await dialog.getByTestId("appointment-correct-submit").click();
    await expectToast(page, "وضعیت نوبت اصلاح شد");
    await expect(dialog).toHaveCount(0);
    await row.getByTestId("appointment-open").click();
    await expect(dialog.getByTestId("appointment-status")).toContainText(/در انتظار|نیازمند تعیین وضعیت/);
    await dialog.getByTestId("appointment-check-in").click();
    await expectToast(page, "حضور ثبت شد");
    await expect(dialog).toHaveCount(0);
    await row.getByTestId("appointment-open").click();
  } else {
    await targets.getByRole("button").click();
    await expect(page.getByTestId("appointment-correct-target-panel").getByRole("option", { name: "در انتظار", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "انصراف", exact: true }).click();
  }
  await expect(dialog.getByTestId("appointment-status")).toContainText("نیازمند تعیین وضعیت");
  await dialog.getByTestId("appointment-complete").click();
  await expectToast(page, "نوبت تکمیل شد");
  await expect(page.getByTestId("appointment-dialog")).toHaveCount(0);

  // Terminal appointment remains inspectable and correctable for authorized staff.
  await page.getByTestId("filter-status").selectOption("COMPLETED");
  const completedMgmt = await findAppointmentRow(page, last);
  await completedMgmt.getByTestId("appointment-open").click();
  await expect(dialog.getByTestId("appointment-terminal-hint")).toBeVisible();
  await expect(dialog.getByTestId("appointment-correct-status")).toBeVisible();
  await expect(dialog.getByTestId("appointment-check-in")).toHaveCount(0);
  await expect(dialog.getByTestId("appointment-cancel")).toHaveCount(0);
  await dialog.getByTestId("appointment-correct-status").click();
  await dialog.getByTestId("appointment-correct-target").getByRole("button").click();
  await expect(page.getByTestId("appointment-correct-target-panel")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("appointment-correct-target-panel")).toBeHidden();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("appointment-correct-target").getByRole("button").click();
  await page.getByTestId("appointment-correct-target-panel").getByRole("option", { name: "لغوشده", exact: true }).click();
  await expect(dialog.getByTestId("appointment-correction-impact")).toContainText("سابقهٔ انجام خدمت");
  await expect(dialog.getByTestId("appointment-correction-impact")).toContainText("سوابق ثبت‌شده حفظ می‌شوند");
  await page.screenshot({path:test.info().outputPath("appointment-correction-impact.png")});
  await dialog.getByTestId("appointment-correct-reason").fill("اصلاح آزمایشی نتیجه");
  await dialog.getByTestId("appointment-correct-submit").click();
  await expectToast(page, "وضعیت نوبت اصلاح شد");
  await expect(dialog).toHaveCount(0);
  await page.getByTestId("filter-status").selectOption("CANCELLED");
  const cancelledMgmt = await findAppointmentRow(page, last);
  await cancelledMgmt.getByTestId("appointment-open").click();
  await expect(dialog.getByTestId("appointment-status")).toContainText("لغوشده");
  await dialog.getByTestId("appointment-correct-status").click();
  await dialog.getByTestId("appointment-correct-target").getByRole("button").click();
  await page.getByTestId("appointment-correct-target-panel").getByRole("option", { name: "انجام‌شده", exact: true }).click();
  await dialog.getByTestId("appointment-correct-reason").fill("خدمت واقعاً انجام شد");
  await dialog.getByTestId("appointment-correct-submit").click();
  await expectToast(page, "وضعیت نوبت اصلاح شد");
  await expect(page.getByTestId("appointment-dialog")).toHaveCount(0);

  // Enter the all-status dashboard explicitly rather than inheriting a prior hash/filter.
  await page.goto("/dashboard#dash-today");
  await expect(page.getByTestId("dashboard-page")).toBeVisible();
  await expect(page.getByTestId("dashboard-count")).toHaveText(/^\d+$/, { timeout: 30_000 });
  // Enlarge page size so a completed row is not stranded beyond the first page.
  const pageSize = page.getByTestId("dashboard-day-page-size-select");
  if (await pageSize.isVisible().catch(() => false)) {
    await pageSize.click();
    const largest = page.getByRole("option").last();
    if (await largest.isVisible().catch(() => false)) await largest.click();
  }
  // The actual completed appointment must remain visible but not offer a status menu.
  const search = page.getByTestId("dashboard-day-search");
  await search.fill("");
  await search.fill(last);
  const completedRow = page.getByTestId("dashboard-row").filter({ hasText: last });
  await expect
    .poll(async () => completedRow.count(), { timeout: 45_000 })
    .toBe(1);
  await expect(completedRow.getByTestId("ops-status-badge")).toHaveAttribute("data-presentation", "completed");
  await expect(completedRow.getByTestId("ops-status-readonly")).toBeVisible();
  await expect(completedRow.getByTestId("ops-status-trigger")).toHaveCount(0);
  await expect(completedRow.getByTestId("ops-status-details").getByTestId("ops-status-badge").locator("svg")).toHaveCount(1);
  await completedRow.getByTestId("ops-status-details").click();
  await expect(page.getByTestId("appointment-dialog")).toBeVisible();
  await expect(page.getByTestId("appointment-status")).toContainText("انجام‌شده");
  await page.getByRole("button", { name: "بستن", exact: true }).click();
  // Upcoming may be empty once today's visits finish; the region itself must still render.
  await expect(page.getByRole("region", { name: "برنامهٔ امروز" })).toBeVisible();
  await expect(
    page.getByTestId("dashboard-row").or(page.getByText("نوبت پیش‌رویی")).first(),
  ).toBeVisible({ timeout: 30_000 });
});
