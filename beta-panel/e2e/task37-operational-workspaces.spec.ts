import { expect, test, type Page } from "@playwright/test";
import { requireCreds } from "./helpers";
import {
  acknowledgeIfAsked, bff, credsFromEnv, deskBook, deskRegisterPatient, expectToast,
  findAppointmentRow, loginAs, tehranSlot,
} from "./ops-helpers";

async function choose(page: Page, id: string, label: string | RegExp) {
  await page.getByTestId(id).getByRole("button").click();
  await page.getByTestId(id + "-panel").getByRole("option", { name: label }).click();
}

test("cashier shifts open, close and retain the counted cash variance", async ({ page }) => {
  requireCreds();
  await loginAs(page, credsFromEnv("OWNER"), "owner");
  const tag = Date.now().toString();
  const departmentName = "صندوق آزمایشی " + tag;
  const department = await bff(page, "POST", "/api/v1/ops/departments", {
    body:{department_code:"SHIFT-"+tag,department_name:departmentName},
  });
  expect(department.status, JSON.stringify(department.body)).toBe(200);
  await page.goto("/finance");
  const section = page.getByTestId("cashier-shifts");
  const label = "Browser shift " + tag;
  await section.getByTestId("cashier-shift-open").click();
  // Isolate the cash-variance scenario from any unrelated open central shift.
  await choose(page, "cashier-shift-department", departmentName);
  const submit = page.getByTestId("cashier-shift-submit");
  await expect(submit).toBeDisabled();
  await page.getByTestId("cashier-shift-label").fill(label);
  await page.getByTestId("cashier-shift-amount").fill("100");
  await submit.click();
  const shift = section.getByTestId("cashier-shift-row").filter({ hasText: label });
  await expect(shift).toBeVisible();
  await shift.getByTestId("cashier-shift-close").click();
  await page.getByTestId("cashier-shift-amount").fill("95");
  await submit.click();
  await expect(section.getByTestId("cashier-shift-success")).toContainText("شیفت بسته");
  await expect(shift).toContainText("-5 تومان");
  await page.reload();
  await section.getByRole("button", { name: "شیفت‌های بسته" }).click();
  await expect(shift).toContainText("-5 تومان");
  await expect(shift.getByTestId("cashier-shift-close")).toHaveCount(0);
});

test("stock item, decimal intake and low-stock threshold persist", async ({ page }) => {
  requireCreds();
  await loginAs(page, credsFromEnv("MANAGER"), "manager");
  await page.goto("/ops");
  const code = "E2E-" + Date.now();
  const name = "کالای آزمایشی " + code;
  const submit = page.getByTestId("inventory-catalog-submit");
  await page.getByTestId("inventory-create-open").click();
  await page.getByTestId("inventory-catalog-name").fill(name);
  await page.getByTestId("inventory-catalog-code").fill(code);
  await choose(page, "inventory-catalog-unit", "میلی‌لیتر");
  await choose(page, "inventory-catalog-scale", "2");
  await submit.click();
  await expect(page.getByTestId("inventory-action-success")).toContainText("کالا تعریف شد");

  await page.getByTestId("inventory-receive-open").click();
  await choose(page, "inventory-catalog-item", new RegExp(name));
  await page.getByTestId("inventory-catalog-quantity").fill("۲٫۵");
  await page.getByTestId("inventory-catalog-reason").fill("آزمون ورود کالا");
  await submit.click();
  await expect(page.getByTestId("inventory-action-success")).toContainText("ورود کالا ثبت شد");

  await page.getByTestId("inventory-threshold-open").click();
  await choose(page, "inventory-catalog-item", new RegExp(name));
  await page.getByTestId("inventory-catalog-quantity").fill("3");
  await submit.click();
  await expect(page.getByTestId("inventory-action-success")).toContainText("حد هشدار ذخیره شد");
  await page.reload();
  await page.getByTestId("inventory-search").fill(code);
  const lot = page.getByTestId("inventory-lot").filter({ hasText: code });
  await expect(lot).toContainText("2.5");
  const items = await bff(page, "GET", "/api/v1/ops/inventory/items");
  expect(items.status).toBe(200);
  expect(items.body?.items).toEqual(expect.arrayContaining([expect.objectContaining({
    item_code: code, quantity_on_hand_scaled: "250", low_stock_threshold_scaled: "300", low_stock: true,
  })]));
});

test("performed appointment becomes a course session and advances the next visit", async ({ page }) => {
  requireCreds();
  await loginAs(page, credsFromEnv("MANAGER"), "manager");
  const marker = "Course" + Date.now().toString().replace(/\d/g,d=>"abcdefghij"[Number(d)]);
  await page.goto("/desk");
  await deskRegisterPatient(page, "Session", marker);
  await deskBook(page, tehranSlot(1, 21));
  await acknowledgeIfAsked(page);
  const appointment = (await page.getByTestId("desk-status").textContent())?.match(
    /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i,
  )?.[0];
  expect(appointment).toBeTruthy();
  const detail = await bff(page, "GET", `/api/v1/appointments/${appointment}`);
  expect(detail.status).toBe(200);
  const patient = detail.body?.patient_profile_id as string;
  const service = detail.body?.service_id as string;
  const course = await bff(page, "POST", "/api/v1/courses/enroll", {
    headers: { "Idempotency-Key": marker },
    body: { patient_id: patient, service_id: service, planned_sessions: 2, interval_kind: "FIXED_DAYS",
      interval_value: 7, reminder_lead_days: 2 },
  });
  expect(course.status).toBe(200);

  await page.goto("/appointments?view=list");
  const row = await findAppointmentRow(page, marker);
  await row.getByTestId("appointment-open").click();
  const appointmentDialog = page.getByTestId("appointment-dialog");
  await expect(appointmentDialog.getByTestId("appointment-check-in")).toHaveCount(0);
  await appointmentDialog.getByTestId("appointment-complete").click();
  await expectToast(page, "نوبت تکمیل شد");

  await page.goto(`/patients/${patient}`);
  const courseRow = page.getByTestId("patient-course-row");
  await courseRow.getByTestId("course-sessions-open").click();
  const submit = page.getByTestId("course-session-submit");
  await expect(submit).toBeDisabled();
  await choose(page, "course-session-evidence", new RegExp(appointment!.slice(0, 8)));
  await submit.click();
  await expect(page.getByTestId("course-session-success")).toBeVisible();
  await expect(page.getByTestId("course-session-history")).toContainText("جلسه 1");
  await page.getByTestId("course-sessions-dialog").getByRole("button", { name: "بستن", exact: true }).last().click();
  await expect(courseRow).toContainText("1/2");
  await expect(courseRow.getByTestId("course-next-suggested")).toBeVisible();
  await expect(courseRow.getByTestId("course-book-next")).toHaveAttribute("href", `/desk?patient=${patient}&service=${service}`);
});
