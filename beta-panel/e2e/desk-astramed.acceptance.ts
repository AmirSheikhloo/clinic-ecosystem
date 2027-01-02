import {expect,test} from "@playwright/test";
import {bff,credsFromEnv,loginAs,deskRegisterPatient,pickComboboxOption,receptionistCreds} from "./ops-helpers";

test("AstraMed receptionist can switch course modes and adjust massage supplies without billing them twice",async({page})=>{
  await loginAs(page,receptionistCreds(),"reception");
  await page.goto("/desk");
  await deskRegisterPatient(page,"پذیرش","آزمایشی");
  const ui=(id:string)=>page.getByTestId(id);
  const button=(name:string)=>page.getByRole("button",{name,exact:true});
  await ui("selected-patient-edit").click();
  await expect(ui("edit-phone")).toHaveValue("09123456789");
  await expect(ui("edit-insurance")).toBeVisible();
  await expect(ui("edit-supplementary")).toBeVisible();
  const badge=await ui("edit-phone").locator("..").locator(".ds-digit-counter-badge").boundingBox();
  const phone=await ui("edit-phone").boundingBox();
  expect(badge!.x).toBeGreaterThan(phone!.x+phone!.width/2);
  await page.screenshot({path:test.info().outputPath("edit.png"),animations:"disabled"});
  const popup=page.getByRole("dialog");
  const before=await popup.boundingBox();
  await button("افزودن تاریخ تولد").click();
  expect(Math.abs((await popup.boundingBox())!.height-before!.height)).toBeLessThanOrEqual(1);
  await ui("edit-gender-female").click();
  await ui("patient-save").click();
  await expect(ui("desk-patient-avatar")).toHaveAttribute("data-gender","female");
  await ui("selected-patient-edit").click();
  await expect(ui("edit-gender-female")).toHaveAttribute("aria-checked","true");
  await page.keyboard.press("Escape");
  await pickComboboxOption(page,"service-select","ارزیابی تغذیه");
  await button("دوره درمانی").click();
  await button("ایجاد دوره مستقل جدید").click();
  await page.getByRole("dialog").getByRole("spinbutton").fill("3");
  await button("تأیید دوره مستقل").click();
  await expect(page.locator(".desk-course-bar")).toContainText("1 از 3");
  await pickComboboxOption(page,"service-select","ماساژ و درمان دستی");
  await expect(page.locator(".desk-course-bar")).toContainText("1 از 6");
  await ui("desk-course").click();
  await button("مراجعه تک‌جلسه‌ای").click();
  await expect(page.locator(".desk-course-bar")).toHaveCount(0);
  const practitioner=ui("practitioner-combobox");
  await expect(practitioner.locator("option")).not.toHaveCount(1);
  await practitioner.selectOption({index:1});
  await ui("desk-advanced-toggle").click();
  await page.getByRole("dialog").locator('input[type=checkbox]').first().check();
  await ui("desk-details-done").click();
  await ui("add-service-line").click();
  const fold=page.locator(".stock-fold");
  await fold.click();
  const children=page.locator(".stock-children");
  await expect(children).toContainText("لیوان بادکش");
  await expect(children).toContainText("روغن ماساژ");
  await page.getByLabel("مقدار لیوان بادکش").fill("3");
  await button("حذف روغن ماساژ تک‌نفره").click();
  await expect(page.getByLabel("مقدار لیوان بادکش")).toHaveValue("3");
  await expect(children).not.toContainText("روغن ماساژ");
  await expect(ui("invoice-total")).toHaveText("64,950");
  await button("تخفیف لیوان بادکش").click();
  await ui("row-cut").fill("950");
  await button("اعمال تخفیف").click();
  await expect(ui("cashier-payable")).toHaveText("64,000");
  await page.screenshot({path:test.info().outputPath("companions.png"),animations:"disabled"});
  await fold.click();
  await expect(fold).toHaveAttribute("aria-expanded","false");
});

test("AstraMed filters unrelated devices when changing the selected service", async ({page}) => {
  await loginAs(page,receptionistCreds(),"reception");
  await page.goto("/desk");
  await deskRegisterPatient(page,"دستگاه","آزمایشی");
  const ui = (id:string) => page.getByTestId(id);
  for(const [service,device] of [
    ["تحریک الکتریکی عضلات","دستگاه تحریک عضلات غرب"],
    ["نوار قلب","نوار قلب غرب"],
  ]){
    await pickComboboxOption(page,"service-select",service);
    await ui("desk-advanced-toggle").click();
    const devices = ui("resource-option").filter({has:page.locator("small",{hasText:"دستگاه"})});
    await expect(devices).toHaveCount(1);
    await expect(devices.first()).toContainText(device);
    await expect(devices.first().locator("input")).toBeChecked();
    await ui("desk-details-done").click();
  }
});

test("future visits start with the selected practitioner and allow manual off-hours",async({page})=>{
  await loginAs(page,receptionistCreds(),"reception");
  await page.goto("/desk");
  await deskRegisterPatient(page,"دوره","آزمایشی");
  const ui=(id:string)=>page.getByTestId(id);
  await pickComboboxOption(page,"service-select","ارزیابی تغذیه");
  await expect(ui("practitioner-combobox").locator("option")).not.toHaveCount(1);
  await ui("practitioner-combobox").selectOption({index:1});
  const provider=await ui("practitioner-combobox").inputValue();
  await ui("desk-course").click();
  await page.getByText("ایجاد دوره مستقل جدید",{exact:true}).click();
  await page.getByRole("dialog").getByRole("spinbutton").fill("4");
  await page.getByText("تأیید دوره مستقل",{exact:true}).click();
  await ui("visit-hour").fill("23");
  await ui("visit-minute").fill("40");
  await ui("add-service-line").click();
  await page.getByRole("button",{name:"مدیریت جلسات",exact:true}).click();
  const planner=page.locator(".session-planner");
  await planner.locator("select").first().selectOption("2");
  await expect(planner.locator(".planner-row")).toHaveCount(2);
  await expect(planner.locator(".planner-row select").first()).toHaveValue(provider);
  await expect(planner.getByTestId("visit-hour").last()).toHaveValue("23");
  await expect(planner.getByText(/این درمانگر در این ساعت/)).toHaveCount(2);
  await page.screenshot({path:test.info().outputPath("planner.png"),animations:"disabled"});
  await planner.locator("button[type=submit]").click();
  await expect(planner).not.toBeVisible();
  await expect(ui("invoice-line-actions-edit")).toBeVisible();
  await expect(page.locator(".desk-warnings")).toHaveCount(0);
  await ui("desk-goto-review").click();
  await expect(ui("desk-booking-options")).toContainText("رزرو نوبت بدون ایجاد فاکتور");
  await ui("desk-booking-options").click();
  await ui("desk-review-confirm").click();
  await expect(ui("invoice-line")).toContainText("نوبت ثبت‌شده",{timeout:20000});
});

test("a course bills the current visit and exactly three distinct later bookings",async({page})=>{
  await loginAs(page,receptionistCreds(),"reception");
  await page.goto("/desk");
  const ui=(id:string)=>page.getByTestId(id);
  await deskRegisterPatient(page,"آزمایشی","چهار جلسه");
  await pickComboboxOption(page,"service-select","تمرین‌درمانی");
  await expect(ui("practitioner-combobox").locator("option")).not.toHaveCount(1);
  await ui("practitioner-combobox").selectOption({index:1});
  await ui("desk-advanced-toggle").click();
  await ui("resource-option").filter({hasText:"سالن تمرین"}).locator("input").check();
  await ui("desk-details-done").click();
  await ui("visit-hour").fill("22");
  await ui("visit-minute").fill("12");
  await ui("add-service-line").click();
  await expect(ui("invoice-total")).toHaveText("40,000");
  await page.getByRole("button",{name:"افزایش جلسات فاکتور"}).click();
  const planner=page.locator(".session-planner");
  await planner.locator("select").first().selectOption("4");
  await planner.getByLabel("جلسات بعدی در فاکتور",{exact:true}).selectOption("3");
  await expect(planner.locator(".planner-row")).toHaveCount(4);
  const clock=planner.getByTestId("appointment-start-time").first();
  const start=(await clock.boundingBox())!;
  await planner.getByTestId("visit-minute").first().fill("1");
  expect(Math.abs((await clock.boundingBox())!.y-start.y)).toBeLessThan(2);
  await planner.getByTestId("visit-minute").first().fill("12");
  await expect(planner.locator(".planner-warning")).toHaveCount(4);
  await planner.locator("button[type=submit]").click();
  await expect(ui("invoice-total")).toHaveText("160,000");
  await ui("invoice-line-actions-edit").click();
  await ui("visit-minute").fill("25");
  await ui("add-service-line").click();
  await expect(ui("invoice-total")).toHaveText("160,000");
  await ui("desk-goto-review").click();
  await ui("visit-method-none").getByRole("button").click();
  await page.getByRole("option",{name:"نقدی",exact:true}).click();
  await expect(ui("pay-CASH")).toHaveValue("160,000");
  const req=page.waitForRequest(r=>r.method()==="POST"&&r.url().endsWith("/finance/desk-checkout"),{timeout:20000});
  await ui("cashier-checkout").click();
  const body=(await req).postDataJSON();
  expect(body.lines).toHaveLength(4);
  expect(new Set(body.lines.map((l:{appointment_id:string})=>l.appointment_id)).size).toBe(4);
  await expect(ui("cashier-result")).toContainText("تسویه شد");
  await ui("reopen-invoice").click();
  await expect(ui("posted-invoice").locator('[role=row]')).toHaveCount(5);
});

test("seeded active course opens its reserved visit instead of creating a new session",async({page})=>{
  await loginAs(page,receptionistCreds(),"reception");
  await page.goto("/desk");
  const ui=(id:string)=>page.getByTestId(id);
  await ui("desk-search-national").click();
  await ui("patient-search-query").fill("5948017591");
  await expect(ui("selected-patient")).toContainText("آرین نجفی");
  await page.getByRole("button",{name:"پیگیری دوره‌های فعال"}).click();
  const dialog=page.getByRole("dialog");
  await expect(dialog).toContainText("2 انجام‌شده");
  await dialog.getByRole("button",{name:"جزئیات جلسات"}).click();
  const link=dialog.getByRole("link",{name:"مشاهده نوبت"});
  await expect(link).toHaveCount(1);
  await expect(link.locator("..")).toContainText("جلسه 3");
  const opened=page.context().waitForEvent("page");
  await link.click();
  const visit=await opened;
  await expect(visit.getByTestId("appointment-reschedule")).toBeVisible();
  const id=new URL(visit.url()).searchParams.get("open");
  expect(id).toBeTruthy();
  const path="/api/v1/appointments/"+id;
  const before=await bff(visit,"GET",path);
  expect(before.body?.course_session).toMatchObject({session:3,total:4});
  await visit.getByTestId("appointment-reschedule").click();
  const time=visit.getByTestId("reschedule-start-time");
  await time.fill((await time.inputValue())==="21:15"?"20:15":"21:15");
  await visit.getByTestId("reschedule-submit").click();
  await expect(visit.getByTestId("appointment-dialog")).toHaveCount(0);
  const after=await bff(visit,"GET",path);
  expect(after.body?.course_session).toEqual(before.body?.course_session);
  expect(after.body?.scheduled_start_at_utc).not.toEqual(before.body?.scheduled_start_at_utc);
  await visit.close();
});

test("undated course credit is separate from billing scheduled visits",async({page})=>{
  await loginAs(page,receptionistCreds(),"reception");
  await page.goto("/desk");
  const ui=(id:string)=>page.getByTestId(id);
  await ui("desk-search-national").click();
  await ui("patient-search-query").fill("1590966554");
  await expect(ui("selected-patient")).toContainText("مریم رحیمی");
  await pickComboboxOption(page,"service-select","تمرین‌درمانی");
  const provider=ui("practitioner-combobox");
  await expect(provider.locator("option")).not.toHaveCount(1);
  await provider.selectOption({label:"امین واعظی"});
  await ui("desk-advanced-toggle").click();
  await ui("resource-option").filter({hasText:"سالن تمرین"}).locator("input").check();
  await ui("desk-details-done").click();
  await ui("visit-hour").fill("20");
  await ui("visit-minute").fill("05");
  await ui("add-service-line").click();
  await ui("desk-goto-review").click();
  const add=page.getByRole("button",{name:"افزودن اعتبار چند جلسه"});
  await expect(add).not.toBeVisible();
  await ui("visit-method-none").getByRole("button").click();
  await page.getByRole("option",{name:"نقدی",exact:true}).click();
  await expect(add).toBeVisible();
  await page.getByLabel("تعداد جلسات آینده",{exact:true}).fill("3");
  await add.click();
  await expect(ui("pay-CASH")).toHaveValue("160,000");
  const request=page.waitForRequest(r=>r.method()==="POST"&&r.url().endsWith("/finance/desk-checkout"),{timeout:20000});
  await ui("cashier-checkout").click();
  const body=(await request).postDataJSON();
  expect(body.lines).toHaveLength(1);
  expect(body.payment_amount_irr).toBe(1600000);
  expect(body.accept_unapplied_credit).toBe(true);
  await expect(ui("cashier-result")).toContainText("تسویه شد");
});

test("central shift retry keeps the original two department reservations",async({page})=>{
  await loginAs(page,credsFromEnv("OWNER"),"owner");
  await page.goto("/desk");
  const ui=(id:string)=>page.getByTestId(id);
  await ui("desk-search-national").click();
  await ui("patient-search-query").fill("7087666371");
  await expect(ui("selected-patient")).toContainText("کسری حسینی");
  for(const [service,provider,department,hour,room] of [
    ["ارزیابی تغذیه","روشنک نیک‌خواه","تغذیه","20",""],
    ["ارزیابی فشار خون","نوید رفیعی","قلب و عروق","21","اتاق معاینه"],
  ]){
    await pickComboboxOption(page,"service-select",service);
    await expect(ui("practitioner-combobox").locator("option")).not.toHaveCount(1);
    await ui("practitioner-combobox").selectOption({label:provider},{timeout:10000});
    await ui("desk-advanced-toggle").click();
    await ui("desk-department").getByRole("button").click();
    await ui("desk-department-panel").getByRole("option",{name:department,exact:true}).click();
    if(room)await page.getByRole("checkbox",{name:room+" اتاق",exact:true}).check();
    await ui("desk-details-done").click();
    await ui("visit-hour").fill(hour);
    await ui("visit-minute").fill("35");
    await ui("add-service-line").click({timeout:15000});
  }
  await expect(ui("invoice-total")).toHaveText("66,000");
  await ui("desk-goto-review").click();
  await expect(ui("cashier-shared-department-hint")).toHaveCount(0);
  await ui("visit-method-none").getByRole("button").click();
  await page.getByRole("option",{name:"نقدی",exact:true}).click();
  await expect(ui("cashier-shared-department-hint")).toBeVisible();
  const ids:string[][]=[];
  page.on("request",r=>{
    if(r.method()==="POST"&&r.url().endsWith("/finance/desk-checkout"))
      ids.push(r.postDataJSON().lines.map((l:{appointment_id:string})=>l.appointment_id));
  });
  await ui("cashier-checkout").click();
  await expect(page.getByText(/شیفت صندوق مرکزی را/)).toBeVisible();
  const shift=await bff(page,"POST","/api/v1/finance/shifts",{
    headers:{"Idempotency-Key":"central-"+Date.now()},body:{label:"مرکزی آزمایشی",opening_cash_irr:0}});
  expect(shift.status).toBe(200);
  await ui("cashier-checkout").click();
  await expect(ui("cashier-result")).toContainText("تسویه شد");
  expect(ids).toHaveLength(2);
  expect(ids[0]).toHaveLength(2);
  expect(ids[1]).toEqual(ids[0]);
  const closed=await bff(page,"POST","/api/v1/finance/shifts/"+shift.body?.id+"/close",{
    headers:{"Idempotency-Key":"close-central-"+Date.now()},body:{counted_cash_irr:660000}});
  expect(closed.status).toBe(200);
  await ui("reopen-invoice").click();
  await expect(ui("posted-invoice").getByRole("link",{name:/مشاهده نوبت/})).toHaveCount(2);
  await ui("new-invoice-same-patient").click();
  await expect(ui("selected-patient")).toContainText("کسری حسینی");
  await expect(ui("invoice-line")).toHaveCount(0);
  await expect(ui("cashier-result")).toHaveCount(0);
  await expect(ui("service-select-input")).toBeVisible();
  expect(ids).toHaveLength(2);
});
