import { expect, test } from "@playwright/test";
import { fillJalaliDateTime } from "./jalali-helpers";
import { bff, credsFromEnv, deskRegisterPatient, loginAs, pickComboboxOption, tehranSlot } from "./ops-helpers";

test("reception submits queued rows for two departments in one booking", async ({ page }) => {
  await loginAs(page, credsFromEnv("OWNER"), "owner");
  const serviceName = process.env.BETA01B_SERVICE_NAME || "Tenant A Consultation";
  const resourceName = process.env.BETA01B_RESOURCE_NAME || "Room Alpha";
  const result = await bff(page, "GET", "/api/v1/catalog/services");
  const services = (Array.isArray(result.body) ? result.body : result.body?.items) as {id:string;service_name:string}[];
  const service = services.find(row => row.service_name === serviceName);
  expect(service).toBeTruthy();
  const departments = [];
  for (const index of [1, 2]) {
    const code = `GROUP-${Date.now()}-${index}`;
    const name = `بخش گروه ${index}`;
    const created = await bff(page, "POST", "/api/v1/ops/departments", {
      body: { department_code: code, department_name: name },
    });
    expect(created.status).toBe(200);
    departments.push(name);
    const linked = await bff(page, "PUT", `/api/v1/ops/departments/${created.body?.id}/links`, {
      body: { kind: "service", target_id: service!.id, is_active: true },
    });
    expect(linked.status).toBe(200);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/desk");
  await deskRegisterPatient(page, "پذیرش گروهی", "بیمار آزمایشی");
  for (const [index, department] of departments.entries()) {
    if (!(await page.getByTestId("desk-advanced-panel").isVisible())) await page.getByTestId("desk-advanced-toggle").click();
    await page.getByTestId("desk-department").getByRole("button").click();
    await page.getByTestId("desk-department-panel").getByRole("option", { name: department, exact: true }).click();
    await pickComboboxOption(page, "service-select", serviceName);
    const check = page.getByTestId("resource-option").filter({ hasText: resourceName }).locator("input");
    await expect(check).toBeVisible();
    await check.check({ force: true });
    await fillJalaliDateTime(page, "appointment-start", tehranSlot(1, 20 + index));
    await page.getByTestId("add-service-line").click();
  }
  const queue = page.getByTestId("invoice-lines");
  for (const department of departments) await expect(queue).toContainText(department);
  await expect(page.getByTestId("cashier-shared-department-hint")).toContainText("ابتدا گروه پذیرش را ثبت کنید");
  await expect(page.getByTestId("cashier-checkout")).toHaveCount(0);
  await page.getByTestId("desk-goto-review").click();
  await expect(page.getByTestId("desk-stage-booking")).toHaveCount(0);
  await expect(page.getByTestId("cashier-checkout")).toBeDisabled();
  await page.getByTestId("desk-back").click();
  await expect(page.getByTestId("desk-stage-booking")).toBeVisible();
  for (const department of departments) await expect(queue).toContainText(department);
  await page.screenshot({path:test.info().outputPath("reception-two-departments.png")});
  await page.getByTestId("group-submit").click();
  const overlap = page.getByTestId("overlap-dialog");
  const status = page.getByTestId("desk-status");
  await expect(overlap.or(status)).toBeVisible();
  if (await overlap.isVisible()) await page.getByTestId("overlap-confirm").click();
  await expect(status).toContainText("گروه پذیرش ثبت شد");
  for (const department of departments) await expect(queue).toContainText(department);
  await expect(page.getByTestId("cashier-shared-department-hint")).toContainText("شیفت فعال صندوق مرکزی");
  const current = await bff(page, "GET", "/api/v1/finance/shifts");
  expect(current.status).toBe(200);
  const central = (current.body?.items as { id: string; department_id: string | null; closed_at_utc: string | null }[])
    .find(row => row.department_id === null && row.closed_at_utc === null);
  let createdShift: string | undefined;
  if (!central) {
    const shift = await bff(page, "POST", "/api/v1/finance/shifts", {
      headers: { "Idempotency-Key": `shared-shift-${Date.now()}` },
      body: { label: "Synthetic group checkout", opening_cash_irr: 0 },
    });
    expect(shift.status, JSON.stringify(shift.body)).toBe(200);
    expect(shift.body?.id).toBeTruthy();
    createdShift = String(shift.body!.id);
  }
  await page.getByTestId("desk-goto-review").click();
  await expect(page.getByTestId("desk-stage-booking")).toHaveCount(0);
  const paid = page.waitForResponse(response => response.url().endsWith("/api/v1/finance/desk-checkout") && response.request().method() === "POST");
  await page.getByTestId("cashier-checkout").click();
  const response = await paid;
  expect(response.status(), await response.text()).toBe(200);
  const body = await response.json();
  expect(body.receipt_id).toBeTruthy();
  expect(body.allocated_total).toBe(body.patient_payable_total);
  await expect(page.getByTestId("cashier-result")).toBeVisible();
  await page.screenshot({path:test.info().outputPath("reception-shared-checkout.png")});
  if (createdShift) {
    const closed = await bff(page, "POST", `/api/v1/finance/shifts/${createdShift}/close`, {
      headers: { "Idempotency-Key": `shared-close-${Date.now()}` },
      body: { counted_cash_irr: body.allocated_total },
    });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
  } else {
    const refreshed = await bff(page, "GET", "/api/v1/finance/shifts");
    expect(refreshed.body?.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: central!.id, closed_at_utc: null }),
    ]));
  }
});
