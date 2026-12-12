import { expect, test } from "@playwright/test";
import { acknowledgeIfAsked, bff, credsFromEnv, deskBook, loginAs, tehranSlot } from "./ops-helpers";

test("manager configures a department and converts a waitlist request through reception", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await loginAs(page, credsFromEnv("OWNER"), "owner");
  const marker = `Round1-${Date.now()}`;
  const departmentName = `بخش آزمایشی ${marker}`;
  const serviceName = process.env.BETA01B_SERVICE_NAME || "Tenant A Consultation";
  await page.goto("/ops");
  await page.getByTestId("ops-dept-code").fill(marker);
  await page.getByTestId("ops-dept-name").fill(departmentName);
  await page.getByTestId("ops-dept-submit").click();
  const department = page.getByTestId("ops-department-row").filter({hasText:departmentName});
  await expect(department).toHaveCount(1);
  await department.getByRole("button", {name:"خدمات و درمانگران"}).click();
  await page.getByTestId("department-link-target").getByRole("button").click();
  await page.getByTestId("department-link-target-panel").getByRole("option", {name:serviceName}).click();
  await department.getByRole("button", {name:"ثبت پیوند"}).click();
  await expect(department.getByTestId("department-links")).toContainText(`${serviceName} · خدمت · فعال`);
  await department.scrollIntoViewIfNeeded();
  await page.screenshot({path:test.info().outputPath("department-configuration-desktop.png")});

  const catalog = await bff(page,"GET","/api/v1/catalog/services");
  expect(catalog.status).toBe(200);
  const services = (Array.isArray(catalog.body) ? catalog.body : catalog.body?.items) as {id:string;service_name:string}[];
  const service = services.find(item=>item.service_name===serviceName);
  expect(service).toBeTruthy();
  const departments = await bff(page,"GET","/api/v1/ops/departments");
  const departmentId = (departments.body?.items as {id:string;department_code:string}[]).find(item=>item.department_code===marker)?.id;
  expect(departmentId).toBeTruthy();
  const people = await bff(page,"GET","/api/v1/patients?q=%D8%B3%D8%A7&limit=5");
  const patient = (people.body?.items as {patient_profile_id:string}[])[0];
  expect(patient?.patient_profile_id).toBeTruthy();
  const entry = await bff(page,"POST","/api/v1/waitlist/entries",{headers:{"Idempotency-Key":marker},
    body:{patient_id:patient.patient_profile_id,service_id:service!.id,department_id:departmentId,notes:marker}});
  expect(entry.status, JSON.stringify(entry.body)).toBe(200);
  const entryId = String(entry.body?.id);
  await page.setViewportSize({width:820,height:1100});
  await page.goto("/waitlist?status=OPEN");
  await page.getByTestId("waitlist-search").fill(marker);
  const result = page.getByTestId("waitlist-item").filter({hasText:marker});
  await expect(result.getByTestId("waitlist-book-desk")).toHaveAttribute("href",new RegExp(`&waitlist=${entryId}$`));
  await result.getByTestId("waitlist-book-desk").click();
  await expect(page.getByTestId("desk-waitlist-conversion")).toBeVisible();
  await page.screenshot({path:test.info().outputPath("waitlist-conversion-tablet.png")});
  await deskBook(page,tehranSlot(1,21));
  await acknowledgeIfAsked(page);
  await page.goto("/waitlist?status=CONVERTED");
  await page.getByTestId("waitlist-search").fill(marker);
  await expect(result).toHaveCount(1);
  await expect(result.getByTestId("waitlist-book-desk")).toHaveCount(0);
  const converted = await bff(page,"GET",`/api/v1/waitlist/entries?status=CONVERTED&q=${marker}`);
  expect(converted.body?.items).toMatchObject([{id:entryId,status:"CONVERTED",department_id:departmentId}]);

  await page.setViewportSize({width:1440,height:1000});
  await page.goto("/dashboard");
  const activity = page.getByRole("table", {name: "وضعیت امروز بخش‌ها"}).getByRole("row").filter({
    has: page.getByRole("rowheader", {name: departmentName, exact: true}),
  });
  await expect(activity.getByRole("cell").nth(0)).toHaveText("1");
  await expect(activity.getByRole("cell").nth(1)).toHaveText("1");
  await expect(page.getByTestId("dashboard-outstanding")).toBeVisible();
  await expect(page.getByTestId("dashboard-finance-comparison")).toBeVisible();
  await page.screenshot({fullPage:true,path:test.info().outputPath("management-dashboard-desktop.png")});
});
