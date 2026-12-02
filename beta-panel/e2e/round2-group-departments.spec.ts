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
  await page.screenshot({path:test.info().outputPath("reception-two-departments.png")});
  await page.getByTestId("group-submit").click();
  const overlap = page.getByTestId("overlap-dialog");
  const status = page.getByTestId("desk-status");
  await expect(overlap.or(status)).toBeVisible();
  if (await overlap.isVisible()) await page.getByTestId("overlap-confirm").click();
  await expect(status).toContainText("گروه پذیرش ثبت شد");
  for (const department of departments) await expect(queue).toContainText(department);
});
