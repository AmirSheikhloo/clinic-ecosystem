import { expect, test } from "@playwright/test";
import { tehranTodayYmd } from "../lib/tehran";
import { fillJalaliDate } from "./jalali-helpers";
import { bff, credsFromEnv, loginAs } from "./ops-helpers";

test("owner sets a Jalali closure and sees an existing booking marked for review", async ({ page }) => {
  await loginAs(page, credsFromEnv("OWNER"), "owner");
  const day = new Date(`${tehranTodayYmd()}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 6);
  const ymd = day.toISOString().slice(0, 10);
  const patient = await bff(page, "POST", "/api/v1/patients", {
    body: { first_name: "ساعت کاری", last_name: "بیمار آزمایشی", identity_type: "EXCEPTION", identity_exception_reason: "Synthetic working hours" },
  });
  expect(patient.status).toBe(201);
  const services = await bff(page,"GET","/api/v1/catalog/services");
  const serviceRows = (Array.isArray(services.body) ? services.body : services.body?.items) as {id:string;service_name:string}[];
  const service = serviceRows.find(row=>row.service_name===(process.env.BETA01B_SERVICE_NAME || "Tenant A Consultation"));
  expect(service).toBeTruthy();
  const resources = await bff(page,"GET","/api/v1/catalog/resources");
  const resourceRows = (Array.isArray(resources.body) ? resources.body : resources.body?.items) as {id:string;resource_name:string}[];
  const room = resourceRows.find(row=>row.resource_name===(process.env.BETA01B_RESOURCE_NAME || "Room Alpha"));
  expect(room).toBeTruthy();
  const body = { beneficiary_patient_id:patient.body?.patient_profile_id, service_id:service?.id, resource_ids:[room?.id],
    start_at_utc:`${ymd}T00:15:00+03:30`, end_at_utc:`${ymd}T00:30:00+03:30` };
  const appointment = await bff(page,"POST","/api/v1/appointments",{headers:{"Idempotency-Key":`working-hours-${Date.now()}`},body});
  expect(appointment.status,JSON.stringify(appointment.body)).toBe(200);
  await page.setViewportSize({width:820,height:1100});
  await page.goto("/ops");
  await page.getByTestId("working-hours-toggle").click();
  try {
    await fillJalaliDate(page,"working-hours-exception",ymd);
    await page.getByTestId("working-hours-add-exception").click();
    await expect(page.getByTestId("exception-hours")).toContainText("تعطیل");
    await page.getByTestId("working-hours-save").click();
    const affected = page.getByTestId("working-hours-affected");
    await expect(affected.locator(`a[href$="open=${appointment.body?.appointment_id}"]`)).toBeVisible();
    await page.getByTestId("working-hours").scrollIntoViewIfNeeded();
    await page.screenshot({path:test.info().outputPath("working-hours-affected-tablet.png")});
    const blocked = await bff(page,"POST","/api/v1/appointments",{headers:{"Idempotency-Key":`closed-hours-${Date.now()}`},
      body:{...body,start_at_utc:`${ymd}T22:00:00+03:30`,end_at_utc:`${ymd}T22:15:00+03:30`}});
    expect(blocked.status).toBe(409);
    expect(blocked.body?.error).toBe("working_hours_closed");
    const original = await bff(page,"GET", `/api/v1/appointments/${appointment.body?.appointment_id}`);
    expect(original.body?.status).toBe("CONFIRMED");
  } finally {
    const schedules = await bff(page,"GET","/api/v1/ops/working-hours");
    const current = (schedules.body?.schedules as {department_id:string|null;practitioner_resource_id:string|null;version:number}[])
      ?.find(row=>!row.department_id && !row.practitioner_resource_id);
    if (current) {
      const restored = await bff(page,"PUT","/api/v1/ops/working-hours",{body:{weekly:null,exceptions:{},expected_version:current.version}});
      expect(restored.status).toBe(200);
    }
  }
});
