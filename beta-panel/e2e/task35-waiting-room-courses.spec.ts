/**
 * Task 35 — operational status filter + patient courses list (no AttributeError).
 */
import { expect, test } from "@playwright/test";
import { assertRtlDocument, requireCreds } from "./helpers";
import { bff, credsFromEnv, gotoNav, loginAs } from "./ops-helpers";

test.describe.configure({ mode: "serial" });

test("Task 35: list offers scheduled status without attendance", async ({ page }) => {
  requireCreds();
  await loginAs(page, credsFromEnv("MANAGER"), "manager");
  await assertRtlDocument(page);
  await page.goto("/appointments?view=list");
  await expect(page.getByTestId("appointments-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("appointments-list")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("waiting-room-filter")).toHaveCount(0);
  await expect(page.getByTestId("filter-status").locator('option[value="CHECKED_IN"]')).toHaveCount(0);
  await page.getByTestId("filter-status").selectOption("CONFIRMED");
  await expect(page.getByTestId("filter-status")).toHaveValue("CONFIRMED");
  await expect(page).toHaveURL(/status=CONFIRMED/);
  await page.getByTestId("filter-capacity-pool").selectOption("MANUAL");
  await expect(page).toHaveURL(/pool=MANUAL/);
  await page.getByTestId("filter-booking-channel").selectOption("MANUAL_STAFF");
  await expect(page).toHaveURL(/channel=MANUAL_STAFF/);
});

test("Task 35: patient courses list returns 200 after profile open", async ({ page }) => {
  requireCreds();
  await loginAs(page, credsFromEnv("MANAGER"), "manager");
  await gotoNav(page, "بیماران", "patients-page");
  await page.getByTestId("patients-search-query").fill("Alpha");
  await page.getByTestId("patients-search-submit").click();
  const row = page.getByTestId("patients-result-row").first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.getByTestId("patients-open-profile").click();
  await expect(page.getByTestId("patient-profile-page")).toBeVisible({ timeout: 20_000 });
  const match = page.url().match(/\/patients\/([^/?#]+)/);
  expect(match?.[1]).toBeTruthy();
  const courses = await bff(page, "GET", `/api/v1/courses/patients/${match![1]}`);
  expect(courses.status).toBe(200);
  expect(courses.body).toBeTruthy();
  expect(Array.isArray((courses.body as { items?: unknown }).items)).toBe(true);
  const panel = page.getByTestId("patient-courses-panel");
  if (await panel.isVisible().catch(() => false)) {
    await expect(panel.getByText(/بارگذاری دوره‌های درمان ناموفق/)).toHaveCount(0);
  }
});


test("Task 35: versioned course templates, enrollment and terminal lifecycle persist", async ({ page }) => {
  requireCreds();
  await loginAs(page, credsFromEnv("MANAGER"), "manager");
  await page.goto("/ops");
  const templates = page.getByTestId("ops-course-templates");
  await expect(templates).toBeVisible();
  await page.getByTestId("course-template-create").click();
  await page.getByTestId("course-template-service-input").click();
  await page.getByTestId("course-template-service-list").getByRole("option").first().click();
  const marker = "COURSE-" + Date.now();
  await page.getByTestId("course-template-code").fill(marker);
  await page.getByTestId("course-template-name").fill("دوره آزمایشی " + marker);
  await page.getByTestId("course-template-planned").fill("6");
  await page.getByTestId("course-template-interval-kind").selectOption("FIXED_DAYS");
  await page.getByTestId("course-template-interval").fill("7");
  await page.getByTestId("course-template-submit").click();
  await expect(page.getByTestId("course-template-message")).toContainText("قالب ثبت شد");
  const row = page.getByTestId("course-template-row").filter({hasText:marker});
  await expect(row).toContainText("نسخه 1");
  const list = await bff(page, "GET", "/api/v1/courses/templates");
  expect(list.status).toBe(200);
  type Template = {id:string; template_code:string; service_id:string; template_version_id:string; planned_sessions:number; interval_kind:string; interval_value:number; reminder_lead_days:number; version_no:number};
  const v1 = (list.body?.items as Template[]).find(t => t.template_code === marker)!;
  expect(v1.template_version_id).toBeTruthy();
  expect(v1.planned_sessions).toBe(6);
  await gotoNav(page, "بیماران", "patients-page");
  await page.getByTestId("patients-search-query").fill("Alpha");
  await page.getByTestId("patients-search-submit").click();
  await page.getByTestId("patients-result-row").first().getByTestId("patients-open-profile").click();
  await expect(page.getByTestId("patient-profile-page")).toBeVisible();
  const patientId = page.url().match(/\/patients\/([^/?#]+)/)![1];
  const enroll = {patient_id:patientId,service_id:v1.service_id,template_version_id:v1.template_version_id,planned_sessions:6,interval_kind:"FIXED_DAYS",interval_value:7,reminder_lead_days:2,prepaid_entitlement_enabled:false};
  const mismatch = await bff(page,"POST","/api/v1/courses/enroll",{body:{...enroll,planned_sessions:7},headers:{"Idempotency-Key":marker+"-mismatch"}});
  expect(mismatch.status).toBe(400);
  expect(mismatch.body?.error).toBe("course_template_policy_mismatch");
  const key = marker + "-enroll";
  const first = await bff(page,"POST","/api/v1/courses/enroll",{body:enroll,headers:{"Idempotency-Key":key}});
  expect(first.status).toBe(200);
  const id = first.body?.id as string;
  expect(id).toBeTruthy();
  const replay = await bff(page,"POST","/api/v1/courses/enroll",{body:enroll,headers:{"Idempotency-Key":key}});
  expect(replay.status).toBe(200);
  expect(replay.body?.id).toBe(id);
  await page.goto("/ops");
  await expect(row).toBeVisible();
  await row.getByTestId("course-template-publish").click();
  await page.getByTestId("course-template-planned").fill("8");
  await page.getByTestId("course-template-submit").click();
  await expect(row).toContainText("نسخه 2");
  const stale = await bff(page,"POST",`/api/v1/courses/templates/${v1.id}/versions`,{body:{template_name:"stale",expected_version:1,planned_sessions:9,interval_kind:"FIXED_DAYS",interval_value:7,reminder_lead_days:2},headers:{"Idempotency-Key":marker+"-stale"}});
  expect(stale.status).toBe(409);
  const courses = await bff(page,"GET",`/api/v1/courses/patients/${patientId}`);
  expect(courses.status).toBe(200);
  const enrolled = (courses.body?.items as Array<{id:string;planned_sessions:number;template_version_id:string;aggregate_version:number}>).filter(c => c.id===id);
  expect(enrolled).toHaveLength(1);
  expect(enrolled[0].planned_sessions).toBe(6);
  expect(enrolled[0].template_version_id).toBe(v1.template_version_id);
  const version = enrolled[0].aggregate_version;
  const premature = await bff(page,"POST",`/api/v1/courses/${id}/lifecycle`,{body:{status:"COMPLETED"},headers:{"If-Match":String(version)}});
  expect(premature.status).toBe(409);
  const missingReason = await bff(page,"POST",`/api/v1/courses/${id}/lifecycle`,{body:{status:"TERMINATED"},headers:{"If-Match":String(version)}});
  expect(missingReason.status).toBe(400);
  expect(missingReason.body?.error).toBe("course_reason_required");
  const term = await bff(page,"POST",`/api/v1/courses/${id}/lifecycle`,{body:{status:"TERMINATED",reason:"درخواست بیمار آزمایشی برای خاتمه دوره"},headers:{"If-Match":String(version)}});
  expect(term.status).toBe(200);
  const terminal = await bff(page,"POST",`/api/v1/courses/${id}/lifecycle`,{body:{status:"ACTIVE"},headers:{"If-Match":String(version+1)}});
  expect(terminal.status).toBe(409);
  await page.goto(`/patients/${patientId}`);
  await expect(page.getByTestId("patient-courses-panel")).toBeVisible();
  await expect(page.getByTestId("patient-course-row").filter({hasText:"خاتمه‌یافته"}).first()).toBeVisible();
  await page.getByTestId("course-filter-TERMINATED").click();
  await expect(page.getByTestId("patient-course-row").first()).toContainText("خاتمه‌یافته");
  await expect(page.getByTestId("patient-course-row").first().getByTestId("course-resume")).toHaveCount(0);
});
