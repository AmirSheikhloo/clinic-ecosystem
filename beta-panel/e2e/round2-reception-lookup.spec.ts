import { expect, test } from "@playwright/test";
import { bff, credsFromEnv, loginAs } from "./ops-helpers";

test("reception can select a patient using an exact phone in the chosen department", async ({ page }) => {
  await loginAs(page, credsFromEnv("MANAGER"), "manager");
  const marker = Date.now().toString();
  const department = `جستجوی پذیرش ${marker}`;
  const phone = "0998" + marker.slice(-7);
  const created = await bff(page,"POST","/api/v1/ops/departments",{
    body:{department_code:`LOOKUP-${marker}`,department_name:department},
  });
  expect(created.status).toBe(200);
  const patient = await bff(page,"POST","/api/v1/patients",{
    body:{first_name:"جستجوی تلفن",last_name:marker,phone,identity_type:"EXCEPTION",identity_exception_reason:"Synthetic exact lookup"},
  });
  expect(patient.status).toBe(201);
  await page.setViewportSize({width:820,height:1100});
  await page.goto("/desk");
  await page.getByTestId("desk-lookup-department").getByRole("button").click();
  await page.getByTestId("desk-lookup-department-panel").getByRole("option",{name:department,exact:true}).click();
  const lookup = page.waitForResponse(response=>response.url().endsWith("/api/patients/lookup/phone") && response.request().method()==="POST");
  await page.getByTestId("patient-search-query").fill(phone);
  const response = await lookup;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON().department_id).toBe(created.body?.id);
  await expect(page.getByTestId("patient-results")).toContainText(marker);
  await page.screenshot({path:test.info().outputPath("reception-exact-lookup-tablet.png")});
  await page.getByTestId("patient-result").filter({hasText:marker}).click();
  await expect(page.getByTestId("desk-department").getByRole("button")).toContainText(department);
});
