import { nameSuffix } from "./ops-helpers";
import { expect, test } from "@playwright/test";
import { isValidNationalIdChecksum } from "../lib/national-id";
import { bff, credsFromEnv, loginAs } from "./ops-helpers";

test("reception can select a patient using an exact phone without an ordinary department selector", async ({ page }) => {
  await loginAs(page, credsFromEnv("MANAGER"), "manager");
  const marker = Date.now().toString();
  const department = `جستجوی پذیرش ${marker}`;
  const prefix = "0998" + marker.slice(-5);
  const checkDigit = Array.from({ length: 10 }, (_, digit) => digit).find((digit) =>
    isValidNationalIdChecksum(prefix + digit),
  );
  const phone = prefix + checkDigit + "7";
  expect(isValidNationalIdChecksum(phone.slice(0, 10))).toBe(true);
  const created = await bff(page,"POST","/api/v1/ops/departments",{
    body:{department_code:`LOOKUP-${marker}`,department_name:department},
  });
  expect(created.status).toBe(200);
  const patient = await bff(page,"POST","/api/v1/patients",{
    body:{first_name:"جستجوی تلفن",last_name:nameSuffix(marker),phone,identity_type:"EXCEPTION",identity_exception_reason:"Synthetic exact lookup"},
  });
  expect(patient.status).toBe(201);
  await page.setViewportSize({width:820,height:1100});
  await page.goto("/desk");
  await expect(page.getByTestId("desk-lookup-department")).toHaveCount(0);
  await expect(page.getByTestId("desk-search-national")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("desk-search-phone").click();
  const seen: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/patients/lookup/") || path === "/api/patients") seen.push(path);
  });
  await page.getByTestId("patient-search-query").fill(phone.slice(0, 10));
  await page.waitForTimeout(400);
  expect(seen).toEqual([]);
  await expect(page.getByTestId("patient-results")).toHaveCount(0);
  const lookup = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/patients/lookup/phone") && response.request().method() === "POST",
    { timeout: 15_000 },
  );
  await page.getByTestId("patient-search-query").fill(phone);
  const response = await lookup;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON().department_id).toBeUndefined();
  await expect(page.getByTestId("patient-results")).toContainText(nameSuffix(marker));
  await page.screenshot({path:test.info().outputPath("reception-exact-lookup-tablet.png")});
  await page.getByTestId("patient-result").filter({hasText:nameSuffix(marker)}).click();
  await expect(page.getByTestId("desk-stage-booking")).toBeVisible();
  await expect(page.getByTestId("desk-advanced-toggle")).toHaveCount(0);
  await expect(page.getByTestId("desk-department")).toHaveCount(0);
});


test("reception national-ID search waits for a complete valid value and distinguishes no-match from failure", async ({ page }) => {
  await loginAs(page, credsFromEnv("MANAGER"), "manager");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/desk");
  const field = page.getByTestId("patient-search-query");
  await expect(field).toBeFocused();
  await expect(page.getByTestId("desk-search-national")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("desk-search-national").click();
  await expect(page.getByTestId("cashier-panel")).toBeHidden();
  await expect(page.getByTestId("patient-first-name")).toHaveCount(0);

  const prefix = "123456789";
  const digit = Array.from({ length: 10 }, (_, n) => n).find(n => isValidNationalIdChecksum(prefix + n));
  expect(digit).toBeDefined();
  const synthetic = prefix + digit;
  let lookups = 0;
  const generic: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === "/api/patients" && url.searchParams.has("q")) generic.push(url.pathname);
  });
  await page.route("**/api/patients/lookup/identifier", async route => {
    lookups += 1;
    expect(route.request().postDataJSON().value).toBe(synthetic);
    await route.fulfill({ status: 200, json: { found: false } });
  });
  await field.fill(prefix);
  await page.waitForTimeout(400);
  expect(lookups).toBe(0);
  expect(generic).toEqual([]);
  await expect(page.getByTestId("patient-search-empty")).toHaveCount(0);
  await field.fill(synthetic);
  await expect(page.getByTestId("patient-search-empty")).toBeVisible();
  expect(lookups).toBe(1);
  expect(generic).toEqual([]);
  await page.screenshot({ path: test.info().outputPath("reception-identification-clean.png") });
  await expect(page.getByTestId("patient-first-name")).toBeVisible();
  await expect(page.getByTestId("desk-registration-insurance")).toBeVisible();
  await expect(page.getByTestId("patient-national-id")).toHaveCount(0);
  await expect(field).toHaveValue(synthetic);
  await expect(field).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("reception-registration-clean.png") });
  await page.getByTestId("desk-reset").click();
  await expect(field).toHaveValue("");
  await expect(page.getByTestId("patient-first-name")).toHaveCount(0);

  await page.unroute("**/api/patients/lookup/identifier");
  await page.route("**/api/patients/lookup/identifier", route =>
    route.fulfill({ status: 503, json: { detail: "synthetic lookup outage" } }));
  await page.getByTestId("desk-search-national").click();
  await field.fill(synthetic);
  await expect(page.getByTestId("toast-item").filter({hasText:/جستجو|خطا|ناموفق|outage/}).first()).toBeVisible();
  await expect(page.getByTestId("patient-search-empty")).toHaveCount(0);
  await expect(page.getByTestId("desk-open-registration")).toBeDisabled();
});


test("unique active national lookup selects automatically", async ({page}) => {
  await loginAs(page, credsFromEnv("MANAGER"), "manager");
  const prefix = "123456789";
  const digit = Array.from({length:10}, (_,n)=>n).find(n=>isValidNationalIdChecksum(prefix+n));
  expect(digit).toBeDefined();
  await page.route("**/api/patients/lookup/identifier", route => route.fulfill({status:200,json:{found:true,patient_profile_id:"d673a917-12a3-4bc9-a3aa-111111111111",person_id:null,first_name:"بیمار",last_name:"آزمایشی",birth_date:"1995-03-21",is_active:true,gender:"FEMALE"}}));
  await page.goto("/desk");
  await page.getByTestId("desk-search-national").click();
  await page.getByTestId("patient-search-query").fill(prefix+digit);
  await expect(page.getByTestId("desk-stage-booking")).toBeVisible();
  await expect(page.getByTestId("selected-patient")).toContainText("بیمار آزمایشی");
  await expect(page.getByTestId("desk-patient-avatar")).toHaveAttribute("data-gender","female");
  await expect(page.getByTestId("summary-patient-identifier")).toContainText(prefix+digit);
  await expect(page.getByTestId("patient-result")).toHaveCount(0);
  await page.getByTestId("desk-back").click();
  await expect(page.getByTestId("selected-patient")).toContainText(prefix+digit);
});


test("approved desk reference: compact booking geometry and real monthly calendar", async ({page}) => {
  await loginAs(page, credsFromEnv("MANAGER"), "manager");
  await page.setViewportSize({width:1536,height:960});
  const prefix="123456789";
  const digit=Array.from({length:10},(_,n)=>n).find(n=>isValidNationalIdChecksum(prefix+n));
  await page.route("**/api/patients/lookup/identifier",route=>route.fulfill({status:200,json:{found:true,patient_profile_id:"d673a917-12a3-4bc9-a3aa-111111111111",person_id:null,first_name:"بیمار",last_name:"آزمایشی",is_active:true,gender:"MALE"}}));
  await page.goto("/desk");
  await expect(page.getByTestId("desk-reset")).toHaveCount(0);
  await page.getByTestId("desk-search-national").click();
  await page.getByTestId("patient-search-query").fill(prefix+digit);
  await expect(page.getByTestId("selected-patient")).toContainText(prefix+digit);
  await expect(page.getByTestId("desk-identified-search")).toHaveCount(0);
  await page.getByTestId("visit-actions").click();
  await expect(page.getByTestId("desk-reset")).toBeVisible();
  await page.keyboard.press("Escape");
  const fields=page.getByTestId("desk-booking-fields");
  await expect(fields).toBeVisible();
  const service=await page.getByTestId("service-select-input").boundingBox();
  const practitioner=await page.getByTestId("practitioner-combobox-input").boundingBox();
  const date=await page.getByTestId("appointment-start").boundingBox();
  const time=await page.getByTestId("appointment-start-time").boundingBox();
  expect(service && practitioner && date && time).toBeTruthy();
  expect(practitioner!.y - service!.y - service!.height).toBeGreaterThanOrEqual(10);
  expect(Math.abs(practitioner!.x+practitioner!.width-service!.x-service!.width)).toBeLessThanOrEqual(2);
  for(const box of [date,time]) expect(Math.abs(service!.y-box!.y)).toBeLessThanOrEqual(5);
  await expect(page.getByTestId("desk-advanced-panel")).toHaveCount(0);
  const cart=await page.getByTestId("desk-cart-column").boundingBox();
  const form=await page.getByTestId("desk-stage-booking").boundingBox();
  expect(cart && form && cart.x+cart.width <= form.x+2).toBeTruthy();
  await page.getByTestId("appointment-start-open").click();
  const calendar=page.getByTestId("appointment-start-picker");
  await expect(calendar.locator(".desk-month-title")).toBeVisible();
  await expect(calendar.locator(".ds-cal-day[aria-pressed=true]")).toHaveCount(1);
  await expect(page.getByTestId("appointment-start-month")).toHaveCount(0);
  await page.screenshot({path:test.info().outputPath("approved-reception-calendar-1536.png")});
  await page.keyboard.press("Escape");
  await expect(calendar).toHaveCount(0);
});


test("desk supports shared phone, registration without repeated phone and other identity types", async ({page}) => {
  await loginAs(page,credsFromEnv("MANAGER"),"manager");
  await page.route("**/api/patients/lookup/phone", route=>route.fulfill({status:200,json:{items:[
    {patient_profile_id:"d673a917-12a3-4bc9-a3aa-111111111111",person_id:null,first_name:"بیمار",last_name:"اول",is_active:true},
    {patient_profile_id:"d673a917-12a3-4bc9-a3aa-222222222222",person_id:null,first_name:"بیمار",last_name:"دوم",is_active:true}
  ]}}));
  await page.goto("/desk");
  await expect(page.getByTestId("desk-reset")).toHaveCount(0);
  await page.getByTestId("desk-search-phone").click();
  await page.getByTestId("patient-search-query").fill("09123456789");
  await expect(page.getByTestId("patient-result")).toHaveCount(2);
  await page.getByTestId("desk-open-registration").click();
  await expect(page.getByTestId("patient-phone")).toHaveCount(0);
  await expect(page.getByTestId("patient-national-id")).toBeVisible();
  await expect(page.getByTestId("desk-gender-unknown")).toHaveCount(0);
  await expect(page.getByTestId("patient-register-submit")).toBeDisabled();
  await page.getByTestId("desk-search-other").click();
  await expect(page.getByTestId("desk-identity-fida")).toBeVisible();
  await expect(page.getByTestId("desk-identity-passport")).toBeVisible();
  await expect(page.getByTestId("desk-identity-exception")).toBeVisible();
});
