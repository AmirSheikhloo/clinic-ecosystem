import { nameSuffix } from "./ops-helpers";
import { expect, test, type Page } from "@playwright/test";
import { bff, credsFromEnv, loginAs } from "./ops-helpers";

async function choose(page:Page, testId:string, name:string) {
  await page.getByTestId(testId).getByRole("button").click();
  await page.getByTestId(`${testId}-panel`).getByRole("option",{name,exact:true}).click();
}

test("manager saves percentage and fixed service rules with exact previews", async ({page}) => {
  await page.setViewportSize({width:1440,height:1000});
  await loginAs(page,credsFromEnv("MANAGER"),"manager");
  const name = `Share${Date.now()}`;
  const staff = await bff(page,"POST","/api/v1/staff",{headers:{"Idempotency-Key":name},
    body:{first_name:name,last_name:"Synthetic",staff_kind:"DOCTOR"}});
  expect(staff.status).toBe(201);
  await page.goto(`/staff?q=${name}`);
  await page.getByTestId("staff-row").filter({hasText:name}).getByTestId("staff-share").click();
  await expect(page.getByTestId("effective-share-rule")).toContainText("قاعدهٔ فعالی");
  await page.getByTestId("share-value").fill("10");
  await page.getByTestId("share-sample").fill("1000000");
  await expect(page.getByTestId("share-preview")).toContainText("سهم درمانگر 100,000 تومان");
  await page.screenshot({path:test.info().outputPath("commission-percentage.png")});
  await page.getByTestId("share-save").click();
  await expect(page.getByTestId("effective-share-rule")).toContainText("10 ٪");

  const serviceName = process.env.BETA01B_SERVICE_NAME || "Tenant A Consultation";
  await choose(page,"share-service",serviceName);
  await choose(page,"share-kind","مبلغ ثابت");
  await page.getByTestId("share-value").fill("200000");
  await page.getByTestId("share-sample").fill("800000");
  await expect(page.getByTestId("share-preview")).toContainText("سهم کلینیک 600,000 تومان");
  await page.getByTestId("share-sample-discount").fill("200000");
  await expect(page.getByTestId("share-preview")).toContainText("سهم درمانگر 150,000 تومان");
  await choose(page, "share-discount-policy", "تخفیف فقط از سهم کلینیک کسر شود");
  await expect(page.getByTestId("share-preview")).toContainText("سهم درمانگر 200,000 تومان");
  await page.setViewportSize({width:820,height:1100});
  await page.screenshot({path:test.info().outputPath("commission-fixed.png")});
  await page.getByTestId("share-save").click();
  await expect(page.getByTestId("effective-share-rule")).toContainText("اختصاصی خدمت");
  await expect(page.getByTestId("share-discount-policy").getByRole("button")).toContainText("تخفیف فقط از سهم کلینیک");
  await page.getByRole("button",{name:"تاریخچهٔ قاعده"}).click();
  await expect(page.getByTestId("share-history")).toContainText("نسخه 1");
  await page.screenshot({path:test.info().outputPath("commission-rule-history.png")});
  await page.getByRole("link",{name:"گزارش سهم درمانگر"}).click();
  await expect(page.getByTestId("practitioner-share-report")).toBeVisible();
  await expect(page.getByText("سهمی برای فیلترهای انتخابی ثبت نشده است.")).toBeVisible();
  await page.screenshot({path:test.info().outputPath("commission-recorded-report.png")});
});

test("manager changes informational insurance and sees it after reload", async ({page}) => {
  await loginAs(page,credsFromEnv("MANAGER"),"manager");
  await page.setViewportSize({width:430,height:920});
  const patientName = "آزمایشی بیمه "+nameSuffix(Date.now());
  const patient = await bff(page,"POST","/api/v1/patients",{body:{first_name:"بیمار",last_name:patientName,
    identity_type:"EXCEPTION",identity_exception_reason:"Synthetic browser coverage evidence"}});
  expect(patient.status).toBe(201);
  await page.goto(`/patients/${patient.body?.patient_profile_id}`);
  await page.getByTestId("patient-insurance-toggle").click();
  await expect(page.getByTestId("patient-insurance-current")).toHaveText("نامشخص · تکمیلی ثبت نشده");
  await choose(page,"insurance-status","دارای بیمه");
  await choose(page,"insurance-company","تأمین اجتماعی");
  await choose(page,"insurance-supplementary","بیمه ایران");
  await page.getByTestId("insurance-save").click();
  await expect(page.getByTestId("patient-insurance-current")).toHaveText("دارای بیمه · تأمین اجتماعی · تکمیلی بیمه ایران");
  await page.reload();
  await page.getByTestId("patient-insurance-toggle").click();
  await expect(page.getByTestId("patient-insurance-current")).toHaveText("دارای بیمه · تأمین اجتماعی · تکمیلی بیمه ایران");
  await page.getByTestId("patient-insurance").scrollIntoViewIfNeeded();
  await page.screenshot({path:test.info().outputPath("insurance-informational-mobile.png")});
  await page.goto(`/patients?q=${encodeURIComponent(patientName)}`);
  const matchingRow = page.getByTestId("patients-result-row").filter({hasText:patientName});
  await expect(matchingRow).toHaveCount(1);
  await choose(page,"patients-insurance-filter","بدون بیمه");
  await expect(matchingRow).toHaveCount(0);
  await choose(page,"patients-insurance-filter","تأمین اجتماعی");
  await expect(matchingRow).toHaveCount(1);
  await page.screenshot({path:test.info().outputPath("insurance-directory-filter.png")});
});
