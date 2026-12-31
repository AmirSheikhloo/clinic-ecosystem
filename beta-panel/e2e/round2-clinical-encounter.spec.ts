import { nameSuffix } from "./ops-helpers";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { tehranTodayYmd } from "../lib/tehran";
import { fillJalaliDate } from "./jalali-helpers";
import { bff, credsFromEnv, loginAs } from "./ops-helpers";

test("assigned practitioner records a first course session and a shared clinical note", async ({ page }) => {
  await loginAs(page,credsFromEnv("OWNER"),"owner");
  const marker = Date.now().toString();
  const login = `clinician-${marker}@synthetic.local`;
  const password = `Synthetic-Note-${marker}!!`;
  const options = await bff(page,"GET","/api/v1/ops/practitioner-mapping-options");
  expect(options.status).toBe(200);
  const provider = (options.body?.resources as {id:string;label:string}[])[0];
  expect(provider?.id).toBeTruthy();
  const staff = await bff(page,"POST","/api/v1/staff",{headers:{"Idempotency-Key":"clinical-staff-"+marker},
    body:{first_name:"درمانگر",last_name:"آزمایشی",staff_kind:"DOCTOR",create_login_account:true,
      login:{login_identifier:login,password}}});
  expect(staff.status,JSON.stringify(staff.body)).toBe(201);
  const mapping = await bff(page,"POST","/api/v1/ops/practitioner-mappings",{
    body:{staff_profile_id:staff.body?.staff_profile_id,resource_id:provider.id},
  });
  expect(mapping.status,JSON.stringify(mapping.body)).toBe(200);
  const role = await bff(page,"POST","/api/v1/access/roles",{body:{role_code:"CLINICAL_"+marker,role_name:"Synthetic clinician",
    permissions:["BETA01B_APPOINTMENTS_LIST","BETA02_APPOINTMENTS_VIEW_DETAILS","BETA02_PRACTITIONER_CLINICAL_VIEW","BETA02_PRACTITIONER_CLINICAL_WRITE"]}});
  expect(role.status,JSON.stringify(role.body)).toBe(201);
  const scopeUrl = `/api/v1/access/roles/${role.body?.role_id}/permission-scopes`;
  const scopes = await bff(page,"GET",scopeUrl);
  expect(scopes.status,JSON.stringify(scopes.body)).toBe(200);
  const clinicalView = "BETA02_PRACTITIONER_CLINICAL_VIEW";
  for (const grant of (scopes.body?.permissions as {code:string;revision:string}[]).filter(row=>row.code!==clinicalView)) {
    const saved = await bff(page,"PUT",scopeUrl+"/"+grant.code,{
      body:{expected_revision:grant.revision, scopes:[{scope_mode:"FILTER",provider_resource_id:provider.id}]},
    });
    expect(saved.status,JSON.stringify(saved.body)).toBe(200);
  }
  await page.goto("/access");
  await page.getByTestId("tab-roles").click();
  await page.getByTestId("role-row").filter({hasText:"CLINICAL_"+marker}).getByTestId("role-scopes").click();
  async function pick(id:string,label:string) {
    await page.getByTestId(id).getByRole("button").click();
    await page.getByTestId(id+"-panel").getByRole("option",{name:label,exact:true}).click();
  }
  await pick("role-scope-permission","مشاهدهٔ پروندهٔ مرتبط درمانگر");
  await pick("role-scope-mode","محدود به انتخاب‌ها");
  await pick("role-scope-provider_resource_id-0",provider.label);
  const saveScope = page.waitForResponse(response=>response.url().endsWith("/permission-scopes/"+clinicalView) && response.request().method()==="PUT");
  await page.getByTestId("role-scope-save").click();
  expect((await saveScope).status()).toBe(200);
  await page.screenshot({path:test.info().outputPath("practitioner-effective-scope.png")});
  await page.keyboard.press("Escape");
  const assigned = await bff(page,"PUT",`/api/v1/access/accounts/${staff.body?.account_id}/roles`,{body:{role_ids:[role.body?.role_id]}});
  expect(assigned.status).toBe(200);
  const patient = await bff(page,"POST","/api/v1/patients",{body:{first_name:"پرونده درمانی",last_name:nameSuffix(marker),
    identity_type:"EXCEPTION",identity_exception_reason:"Synthetic clinical evidence"}});
  expect(patient.status).toBe(201);
  const catalog = await bff(page,"GET","/api/v1/catalog/services");
  const services = (Array.isArray(catalog.body) ? catalog.body : catalog.body?.items) as {id:string;service_name:string}[];
  const service = services.find(item=>item.service_name==="No Requirement Service");
  expect(service).toBeTruthy();
  // The synthetic clinician has already been mapped; explicitly grant this service.
  const eligibility = await bff(page,"POST","/api/v1/ops/eligibility",{
    body:{practitioner_mapping_id:mapping.body?.id,service_id:service!.id,is_active:true},
  });
  expect(eligibility.status,JSON.stringify(eligibility.body)).toBe(200);
  const day = new Date(`${tehranTodayYmd()}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate()+2);
  const ymd = day.toISOString().slice(0,10);
  const booked = await bff(page,"POST","/api/v1/appointments",{headers:{"Idempotency-Key":"clinical-book-"+marker},
    body:{beneficiary_patient_id:patient.body?.patient_profile_id,service_id:service?.id,resource_ids:[provider.id],
      start_at_utc:`${ymd}T23:15:00+03:30`,end_at_utc:`${ymd}T23:30:00+03:30`}});
  expect(booked.status,JSON.stringify(booked.body)).toBe(200);
  const appointment = `/api/v1/appointments/${booked.body?.appointment_id}`;
  for (const action of ["complete"]) {
    const detail = await bff(page,"GET",appointment);
    const status = await bff(page,"POST",appointment+"/"+action,{headers:{"If-Match":String(detail.body?.aggregate_version),
      "Idempotency-Key":`clinical-${action}-${marker}`}});
    expect(status.status,JSON.stringify(status.body)).toBe(200);
  }
  const course = await bff(page,"POST","/api/v1/courses/enroll",{headers:{"Idempotency-Key":"clinical-course-"+marker},
    body:{patient_id:patient.body?.patient_profile_id,service_id:service?.id,planned_sessions:4}});
  expect(course.status,JSON.stringify(course.body)).toBe(200);
  await page.goto(`/patients/${patient.body?.patient_profile_id}`);
  await page.getByTestId("course-sessions-open").click();
  await page.getByTestId("course-team-toggle").click();
  await pick("course-team-member","درمانگر آزمایشی");
  await page.getByTestId("course-team-share").click();
  await expect(page.getByTestId("course-team-member").getByRole("button")).toContainText("عضو تیم");
  await page.screenshot({path:test.info().outputPath("round3-shared-course-team.png")});
  await page.context().clearCookies();
  await loginAs(page,{login,password},"practitioner");
  await page.setViewportSize({width:820,height:1100});
  await page.goto(`/appointments?view=list&date=${ymd}&open=${booked.body?.appointment_id}`);
  await page.getByTestId("clinical-encounter-toggle").click();
  await expect(page.getByTestId("clinical-service-history")).toContainText(service!.service_name);
  const progress = page.getByTestId("clinical-course-progress");
  await expect(progress).toContainText("4 برنامه‌ریزی‌شده");
  await expect(progress).toContainText("0 انجام‌شده");
  await progress.getByRole("button",{name:"ثبت جلسه از این نوبت"}).click();
  await expect(progress).toContainText("1 انجام‌شده");
  const note = "یادداشت ساختگی برای آزمون ثبت اقدام درمانگر";
  await page.getByTestId("clinical-note-body").fill(note);
  day.setUTCDate(day.getUTCDate()+10);
  await fillJalaliDate(page,"clinical-note-follow-up",day.toISOString().slice(0,10));
  await page.getByTestId("clinical-note-save").click();
  await expect(page.getByTestId("clinical-notes")).toContainText(note);
  await expect(page.getByTestId("clinical-notes")).toContainText("پیشنهاد مراجعهٔ بعدی");
  await pick("clinical-note-audience",`تیم درمان · ${service?.service_name} · ${String(course.body?.id).slice(0,8)}`);
  const sharedNote = "یادداشت مشترک ساختگی تیم درمان";
  await page.getByTestId("clinical-note-body").fill(sharedNote);
  await page.getByRole("checkbox",{name:"نمایش در گزارش بالینی مجاز"}).check();
  await page.getByTestId("clinical-note-save").click();
  await expect(page.getByTestId("clinical-notes")).toContainText("مشترک تیم درمان");
  await page.getByTestId("clinical-notes").scrollIntoViewIfNeeded();
  await page.screenshot({path:test.info().outputPath("practitioner-clinical-notes-tablet.png")});
  await page.getByRole("button",{name:"یادداشت‌های بالینی قابل گزارش"}).click();
  await expect(page.getByTestId("clinical-notes")).toContainText(sharedNote);
  const downloadWait = page.waitForEvent("download");
  await page.getByRole("button",{name:"CSV یادداشت‌های بالینی"}).click();
  const csv = await readFile(await (await downloadWait).path(),"utf8");
  expect(csv).toContain(sharedNote);
  expect(csv).not.toContain(note);
  await page.getByRole("button",{name:"بازگشت به پروندهٔ مرتبط"}).click();
  await page.getByTestId("clinical-notes").getByRole("listitem").filter({hasText:sharedNote})
    .getByTestId("clinical-note-retract").click();
  await page.getByTestId("clinical-note-retraction-reason").fill("اصلاح ساختگی اطلاعات درمانی");
  await page.getByTestId("clinical-note-confirm-retraction").click();
  await expect(page.getByTestId("clinical-notes")).toContainText("پس‌گرفته‌شده");
  expect((await bff(page,"GET", `/api/v1/patients/${patient.body?.patient_profile_id}`)).status).toBe(403);
  await page.goto("/dashboard");
  await expect(page.getByTestId("dashboard-assigned-course-progress")).toContainText("1 از 4 جلسه انجام شد");
  await page.screenshot({path:test.info().outputPath("round3-practitioner-course-dashboard.png")});
});
