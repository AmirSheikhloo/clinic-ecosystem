import {expect,test} from "@playwright/test";
import {loginAs,deskRegisterPatient,pickComboboxOption,receptionistCreds} from "./ops-helpers";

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

test("future visits start with the selected practitioner and reject off-hours",async({page})=>{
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
  await page.getByRole("button",{name:"مدیریت جلسات"}).click();
  const planner=page.locator(".session-planner");
  await planner.locator("select").first().selectOption("2");
  await expect(planner.locator(".planner-row")).toHaveCount(2);
  await expect(planner.locator(".planner-row select").first()).toHaveValue(provider);
  await expect(planner.getByTestId("visit-hour").last()).toHaveValue("23");
  await expect(planner.getByText(/این درمانگر در این ساعت/)).toHaveCount(2);
  await page.screenshot({path:test.info().outputPath("planner.png"),animations:"disabled"});
  await planner.locator("button[type=submit]").click();
  await expect(planner).toBeVisible();
});
