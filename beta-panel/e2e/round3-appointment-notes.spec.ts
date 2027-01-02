import { nameSuffix } from "./ops-helpers";
import { readFile } from "node:fs/promises";
import { expect,test } from "@playwright/test";
import { tehranTodayYmd } from "../lib/tehran";
import { bff,credsFromEnv,loginAs,ensurePractitionerService } from "./ops-helpers";

test("reception note persists, marks the calendar and exports only reportable text",async({page})=>{
  await loginAs(page,credsFromEnv("OWNER"),"owner");
  const marker = Date.now().toString();
  const patient = await bff(page,"POST","/api/v1/patients",{body:{
    first_name:"یادداشت نوبت",last_name:nameSuffix(marker),
    identity_type:"EXCEPTION",identity_exception_reason:"Synthetic notes test patient",
  }});
  expect(patient.status).toBe(201);
  const catalog = await bff(page,"GET","/api/v1/catalog/services");
  const services = (Array.isArray(catalog.body) ? catalog.body : catalog.body?.items) as {id:string;service_name:string}[];
  const service = services.find(item=>item.service_name==="No Requirement Service");
  expect(service).toBeTruthy();
  const resources = await bff(page,"GET","/api/v1/catalog/resources");
  expect(resources.status).toBe(200);
  const provider = (resources.body?.items as {id:string;resource_type:string}[])
    .find(item=>item.resource_type==="PRACTITIONER");
  expect(provider).toBeTruthy();
  await ensurePractitionerService(page, provider!.id, service!.id);
  const date = new Date(`${tehranTodayYmd()}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate()+8);
  const ymd = date.toISOString().slice(0,10);
  const booking = await bff(page,"POST","/api/v1/appointments",{headers:{"Idempotency-Key":"appointment-note-"+marker},body:{
    beneficiary_patient_id:patient.body?.patient_profile_id, service_id:service?.id, resource_ids:[provider!.id],
    start_at_utc:`${ymd}T21:15:00+03:30`,end_at_utc:`${ymd}T21:45:00+03:30`,
  }});
  expect(booking.status,JSON.stringify(booking.body)).toBe(200);
  const href = `/appointments?view=day&date=${ymd}&open=${booking.body?.appointment_id}`;
  await page.goto(href);
  await page.getByTestId("appointment-notes-toggle").click();
  await expect(page.getByRole("searchbox", { name: "جست‌وجوی متن یادداشت" })).toHaveCount(0);
  await expect(page.getByTestId("appointment-note-body")).toBeHidden();
  await page.getByTestId("appointment-note-add").click();
  const text = "تأخیر ساختگی برای آزمون یادداشت";
  await page.getByTestId("appointment-note-body").fill(text);
  await page.getByRole("checkbox",{name:"نمایش در گزارش مجاز نوبت"}).check();
  await page.getByTestId("appointment-note-save").click();
  await expect(page.getByTestId("appointment-note-list")).toContainText(text);
  await expect(page.getByTestId("appointment-drawer-note-marker")).toBeVisible();
  await page.screenshot({path:test.info().outputPath("appointment-drawer-active-note.png")});
  await page.reload();
  await page.getByTestId("appointment-notes-toggle").click();
  await expect(page.getByTestId("appointment-note-list")).toContainText(text);
  await page.getByTestId("appointment-note-history-link").click();
  await expect(page.getByTestId("appointment-notes-workspace")).toBeVisible();
  await page.getByRole("button", { name: "جست‌وجوی یادداشت‌ها" }).click();
  const search = page.getByRole("searchbox", { name: "جست‌وجوی متن یادداشت" });
  await expect(search).toBeFocused();
  await search.fill("عبارت موجود نیست");
  await page.getByRole("button",{name:"جست‌وجو",exact:true}).click();
  await expect(page.getByText("یادداشت منطبقی پیدا نشد.")).toBeVisible();
  await page.getByRole("button",{name:"پاک‌کردن جست‌وجو"}).click();
  await expect(page.getByTestId("appointment-note-list")).toContainText(text);
  await page.screenshot({path:test.info().outputPath("round3-appointment-operational-note.png")});
  await page.getByRole("button",{name:"قابل درج در گزارش"}).click();
  const downloadWait = page.waitForEvent("download");
  await page.getByRole("button",{name:"CSV یادداشت‌ها"}).click();
  expect(await readFile(await (await downloadWait).path(),"utf8")).toContain(text);
  await page.evaluate(()=>{
    const open = window.open.bind(window);
    window.open = (...args) => {
      const popup = open(...args);
      if (popup) popup.print = () => { popup.document.documentElement.dataset.printInvoked = "true"; };
      return popup;
    };
  });
  const popupWait = page.waitForEvent("popup");
  await page.getByRole("button",{name:"چاپ یادداشت‌ها"}).click();
  const popup = await popupWait;
  await expect(popup.locator("html")).toHaveAttribute("dir","rtl");
  await expect(popup.locator("html")).toHaveAttribute("data-print-invoked","true");
  await expect(popup.getByRole("row").filter({hasText:text})).toBeVisible();
  await popup.screenshot({path:test.info().outputPath("round3-appointment-notes-print.png")});
  await popup.close();
  await page.getByRole("button", {name:"همه یادداشت‌ها"}).click();
  await page.getByRole("button", {name:"عملیات یادداشت"}).click();
  await expect(page.getByRole("menuitem", { name: "ویرایش یادداشت" })).toBeVisible();
  await page.screenshot({path:test.info().outputPath("appointment-note-overflow-menu.png"), animations: "disabled"});
  await page.getByTestId("appointment-note-edit").click();
  const revised = "اصلاح متن تأخیر برای گزارش آزمایشی";
  await page.getByTestId("appointment-note-edit-body").fill(revised);
  await page.getByTestId("appointment-note-edit-reason").fill("ساعت تماس بررسی شد");
  await expect(page.getByRole("link", { name: "بازگشت به نمای قبلی" })).toHaveCount(0);
  await page.screenshot({path:test.info().outputPath("appointment-note-revision-editor.png"), animations: "disabled"});
  await page.getByRole("button", { name: "ثبت نسخهٔ جدید" }).click();
  await expect(page.getByTestId("appointment-note-list")).toContainText(revised);
  await expect(page.getByTestId("appointment-note-list")).toContainText("ویرایش‌شده");
  await page.getByRole("button", { name: "نسخه‌های یادداشت" }).click();
  await expect(page.getByRole("region", { name: "نسخه‌های یادداشت" })).toContainText(text);
  await expect(page.getByRole("region", { name: "نسخه‌های یادداشت" })).toContainText("ساعت تماس بررسی شد");
  await page.getByRole("button", {name:"عملیات یادداشت"}).click();
  await page.getByTestId("appointment-note-retract").click();
  await page.getByTestId("appointment-note-reason").fill("پس‌گرفتن یادداشت آزمایشی");
  await page.getByTestId("appointment-note-confirm-retract").click();
  await expect(page.getByTestId("appointment-note-list")).toContainText("پس‌گرفتن یادداشت آزمایشی");
  await page.getByRole("link", { name: "بازگشت به نمای قبلی" }).click();
  await expect(page.getByTestId("appointment-notes-toggle")).toBeVisible();
  await expect(page.getByTestId("appointment-drawer-note-marker")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("appointment-note-marker")).toHaveCount(0);
});
