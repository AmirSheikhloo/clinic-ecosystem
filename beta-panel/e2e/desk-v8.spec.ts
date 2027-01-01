import { expect, test } from "@playwright/test";
import { credsFromEnv, deskBook, tehranSlot, deskRegisterPatient, loginAs, pickComboboxOption } from "./ops-helpers";

test("desk validates time and previews stock and split payment without submitting", async ({ page }) => {
  await loginAs(page, credsFromEnv("OWNER"), "owner");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/desk");
  const sidebar = page.getByTestId("app-sidebar");
  const topbar = page.getByTestId("app-topbar");
  await expect(page.getByTestId("desk-stage-patient")).toBeVisible();
  await expect(sidebar).toBeVisible();
  const initialSidebar = await sidebar.boundingBox();
  const initialTopbar = await topbar.boundingBox();
  await deskRegisterPatient(page, "بیمار", "آزمایشی");
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/api\/(v1\/)?(appointments|finance)/.test(r.url())) writes.push(r.url());
  });
  const ui = (id: string) => page.getByTestId(id);
  await expect(ui("desk-status")).toHaveCount(0, { timeout: 7500 });
  await expect(ui("desk-footer").getByTestId("print-estimate")).toBeVisible();
  await expect(ui("desk-footer").getByTestId("desk-add-multi-patient")).toBeVisible();
  await expect(sidebar).toBeVisible();
  for (const id of ["breadcrumbs", "tehran-clock", "topbar-account"]) {
    await expect(topbar.getByTestId(id)).toBeVisible();
  }
  expect(await sidebar.boundingBox()).toEqual(initialSidebar);
  expect(await topbar.boundingBox()).toEqual(initialTopbar);
  await ui("visit-hour").fill("24");
  await expect(ui("visit-hour")).not.toHaveValue("24");
  await ui("visit-hour").fill("11");
  await expect(ui("visit-minute")).toBeFocused();
  await ui("visit-minute").fill("45");
  await ui("visit-minute").press("Enter");
  await ui("product-tab").click();
  const first = ui("sale-product").locator('option:not([value=""])').first();
  await expect(first).toBeAttached();
  await pickComboboxOption(page, "sale-product", await first.innerText());
  const quantity=page.locator("#product-quantity");
  await quantity.fill("۵۰۰۰۰۰");
  await expect(quantity).toHaveValue("500000");
  await expect(ui("add-product")).toBeEnabled();
  await quantity.fill("1");
  await ui("add-product").click();
  await page.getByLabel("افزایش تعداد",{exact:true}).click();
  await expect(ui("invoice-line")).toContainText("2");
  await page.getByLabel("کاهش تعداد",{exact:true}).click();
  await ui("service-tab").click();
  await expect(ui("visit-minute")).toHaveValue("45");
  for (let iteration = 0; iteration < 3; iteration++) {
    await ui("product-tab").click();
    await expect(ui("selected-patient")).toHaveCount(1);
    await ui("service-tab").click();
    await expect(ui("selected-patient")).toHaveCount(1);
  }
  await ui("sidebar-toggle").click();
  await expect(sidebar).toHaveAttribute("data-collapsed", "true");
  await expect.poll(async () => (await sidebar.boundingBox())!.width).toBeLessThanOrEqual(68);
  await page.screenshot({ path: test.info().outputPath("desk-sidebar-collapsed.png") });
  await expect(ui("invoice-line")).toHaveCount(1);
  await expect(ui("tehran-clock")).toBeVisible();
  await ui("sidebar-toggle").click();
  await expect(sidebar).toHaveAttribute("data-collapsed", "false");
  await expect.poll(async () => (await sidebar.boundingBox())!.width).toBe(initialSidebar!.width);
  for (const [width, height] of [
    [320, 640],
    [390, 844],
    [820, 1024],
    [1024, 768],
    [1280, 720],
    [1366, 768],
    [1920, 1080],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(1);
    if ([1024, 1366, 1920].includes(width)) {
      await page.screenshot({ path: test.info().outputPath(`desk-outlet-${width}.png`) });
    }
    const line = ui("invoice-line").last();
    await line.scrollIntoViewIfNeeded();
    const [row, footer, fields, invoice, print, add] = await Promise.all(
      [
        line,
        ui("desk-footer"),
        ui("desk-stage-booking"),
        ui("desk-cart-column"),
        ui("print-estimate"),
        ui("desk-add-multi-patient"),
      ].map((element) => element.boundingBox()),
    );
    expect(row!.y + row!.height).toBeLessThanOrEqual(footer!.y + 1);
    if (width >= 1024) {
      await expect(sidebar).toBeVisible();
      const rail = await sidebar.boundingBox();
      expect(footer!.x + footer!.width).toBeLessThanOrEqual(rail!.x);
      expect(fields!.x + fields!.width).toBeLessThanOrEqual(rail!.x);
      expect(Math.abs(print!.y - add!.y)).toBeLessThanOrEqual(1);
      expect(add!.x - print!.x - print!.width).toBeGreaterThanOrEqual(6);
    } else {
      await expect(ui("mobile-nav-open")).toBeVisible();
    }
    if (width >= 1280) {
      expect(fields!.x - invoice!.x - invoice!.width).toBeGreaterThanOrEqual(12);
    } else {
      expect(invoice!.y).toBeGreaterThan(fields!.y + fields!.height);
    }
  }
  await ui("selected-patient-edit").click();
  await expect(ui("edit-phone")).toHaveValue("09123456789");
  await expect(ui("patient-dossier")).toHaveText(/^\d+$/);
  await ui("patient-last-name").fill("علي۴۲3ئك");
  await expect(ui("patient-last-name")).toHaveValue("علییک");
  await ui("patient-last-name").fill("آزمایشی جدید");
  await ui("patient-save").click();
  await expect(ui("summary-patient")).toHaveText("بیمار آزمایشی جدید");
  await expect(ui("invoice-line")).toHaveCount(1);
  await expect(ui("visit-ready")).toHaveText("0");
  const gross = Number((await ui("invoice-total").innerText()).replaceAll(",", ""));
  await ui("line-discount").click();
  await ui("row-cut").fill("10");
  await page.getByRole("button", { name: "اعمال تخفیف" }).click();
  await expect(ui("invoice-line")).toContainText("10 تومان تخفیف");
  await ui("desk-goto-review").click();
  await page.getByRole("button", { name: "تخفیف فاکتور", exact: true }).click();
  await ui("cashier-discount-fixed-mode").click();
  await ui("cashier-discount").fill("10");
  await expect(ui("invoice-patient")).toHaveText("بیمار آزمایشی جدید");
  await ui("visit-method-none").getByRole("button").click();
  await page.getByRole("option",{name:"نقدی",exact:true}).click();
  await ui("pay-CASH").fill("100");
  await ui("visit-add-method").click();
  await ui("pay-POS").fill("200");
  await expect(ui("payment-remaining")).toHaveText((gross - 320).toLocaleString("en-US") + " تومان");
  await expect(ui("payment-remaining")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("desk-split.png") });
  await page.keyboard.press("Escape");
  await expect(ui("desk-review-confirm")).toHaveCount(0);
  await expect(ui("invoice-line")).toHaveCount(1);
  await expect(ui("selected-patient")).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath("desk-items.png"), fullPage: true });
  await expect(ui("visit-ready")).toHaveText("300");
  await ui("visit-review").click();
  await page.getByRole("button",{name:"تخفیف فاکتور",exact:true}).click();
  await expect(ui("cashier-discount")).toHaveValue("10");
  await ui("visit-save-payment").click();
  await expect(ui("visit-ready")).toHaveText("300");
  expect(writes).toEqual([]);
});


test("one final click books and posts exactly once without leaving the desk",async({page})=>{
  await loginAs(page,credsFromEnv("OWNER"),"owner");
  await page.goto("/desk");
  await deskRegisterPatient(page,"پذیرش","پرداخت آزمایشی");
  const writes:string[]=[];
  page.on("request",req=>{
    if(req.method()==="POST" && /\/(appointments\/group|finance\/desk-checkout)$/.test(req.url()))writes.push(req.url());
  });
  await deskBook(page,tehranSlot(0,21),"invoice");
  await expect(page.getByTestId("cashier-result")).toBeVisible();
  await expect(page.getByTestId("visit-review-dialog")).toHaveCount(0);
  await expect(page.getByTestId("desk-stage-booking")).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[0]).toContain("/appointments/group");
  expect(writes[1]).toContain("/finance/desk-checkout");
  await expect(page.getByTestId("cashier-result")).toContainText("پرداخت نشده");
  await page.getByTestId("print-receipt").click();
  await expect(page.getByTestId("receipt-preview")).toContainText("مانده");
  await expect(page.locator(".receipt-slip .slip-header")).not.toContainText("AstraMed");
  await expect(page.locator(".receipt-slip")).toContainText("بدهی");
  await expect(page.locator(".receipt-slip .slip-summary")).toContainText("مجموع قابل پرداخت");
  await page.keyboard.press("Escape");
  await page.evaluate(()=>{
    window.astraPrinter={
      list:async()=>({names:["Test"]}),select:async()=>true,
      print:async rows=>{
        document.documentElement.dataset.slip=JSON.stringify(rows);
        return true;
      },
    };
  });
  await page.getByTestId("print-receipt").click();
  await expect(page.locator("html")).toHaveAttribute("data-slip",/شماره قبض/);
  await expect(page.locator("html")).not.toHaveAttribute("data-slip",/09123456789/);
  await expect(page.getByTestId("receipt-preview")).toHaveCount(0);
  await page.getByTestId("reopen-invoice").click();
  await expect(page.getByTestId("posted-invoice")).toContainText("مبلغ فاکتور");
  await page.getByTestId("balance-payment").fill("100");
  await page.getByTestId("collect-balance").click();
  await expect(page.getByTestId("posted-invoice")).toContainText("دریافت ثبت شد");
  await expect(page.getByTestId("receipt-method-edit")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByTestId("next-admission").click();
  await expect(page.getByTestId("desk-stage-patient")).toBeVisible();
  expect(writes).toHaveLength(2);
});

test("manager print settings preview both paper widths without exposing software branding",async({page})=>{
  await loginAs(page,credsFromEnv("OWNER"),"owner");
  await page.goto("/access?tab=system");
  await expect(page.getByTestId("print-settings")).toBeVisible();
  await page.getByTestId("receipt-clinic-name").fill("درمانگاه آزمایشی");
  await page.getByRole("button",{name:"پیش‌نمایش قبض",exact:true}).click();
  const slip=page.getByTestId("settings-receipt-preview").locator(".receipt-slip");
  await expect(slip).toContainText("درمانگاه آزمایشی");
  await expect(slip).not.toContainText("AstraMed");
  await expect(slip.locator(".slip-columns")).toBeVisible();
  await expect(slip).toHaveAttribute("data-width","80");
  await page.keyboard.press("Escape");
  await page.getByTestId("station-paper-width").getByRole("button").click();
  await page.getByTestId("station-paper-width-panel").getByRole("option",{name:"58 میلی‌متر"}).click();
  await page.getByRole("button",{name:"پیش‌نمایش قبض",exact:true}).click();
  await expect(slip).toHaveAttribute("data-width","58");
  await expect(slip.locator(".slip-columns")).toBeVisible();
  expect(await slip.evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(1);
});

test("configured station automatically prints once after checkout, not during draft",async({page})=>{
  await loginAs(page,credsFromEnv("OWNER"),"owner");
  await page.goto("/desk");
  await deskRegisterPatient(page,"چاپ","آزمایشی");
  await page.evaluate(()=>{
    window.astraPrinter={
      list:async()=>({names:["Test"],name:"Test",width:80,autoPrint:true}),
      select:async()=>true,
      print:async rows=>{
        const html=document.documentElement;
        html.dataset.printCount=String(Number(html.dataset.printCount||0)+1);
        html.dataset.slip=JSON.stringify(rows);
        return true;
      }
    };
  });
  await deskBook(page,tehranSlot(0,22),"invoice");
  await expect(page.getByTestId("cashier-result")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-print-count","1");
  await expect(page.locator("html")).toHaveAttribute("data-slip",/شماره قبض/);
  await expect(page.locator("html")).not.toHaveAttribute("data-slip",/AstraMed/);
  await expect(page.getByTestId("receipt-preview")).toHaveCount(0);
});

test("group checkout retains patient boundaries and produces individual and combined receipts",async({page})=>{
  await loginAs(page,credsFromEnv("OWNER"),"owner");
  await page.goto("/desk");
  const ui=(id:string)=>page.getByTestId(id);
  const add=async(name:string,hour:number)=>{
    await deskRegisterPatient(page,name,"گروهی");
    await pickComboboxOption(page,"service-select",process.env.BETA01B_SERVICE_NAME||"Tenant A Consultation");
    await ui("desk-advanced-toggle").click();
    await ui("resource-option").filter({hasText:process.env.BETA01B_RESOURCE_NAME||"Room Alpha"}).locator("input").check();
    await ui("desk-details-done").click();
    await ui("visit-hour").fill(String(hour));
    await ui("visit-minute").fill("00");
    await ui("add-service-line").click();
    await expect(ui("invoice-line")).toHaveCount(1);
  };
  await add("آوا",10);
  const value=Number((await ui("invoice-total").innerText()).replaceAll(",",""));
  await expect(ui("multi-patient-cart")).toHaveCount(0);
  await ui("desk-add-multi-patient").click();
  await expect(ui("desk-resume-multi-cart")).toBeVisible();
  await add("شادی",12);
  await expect(ui("multi-patient-slot")).toHaveCount(2);
  await expect(ui("invoice-total")).toHaveText((value*2).toLocaleString("en-US"));
  await ui("desk-goto-review").click();
  await page.getByRole("button",{name:"یادداشت نوبت",exact:true}).click();
  await page.getByLabel("متن یادداشت").fill("پیام چاپ آزمایشی");
  await page.getByLabel("روی فیش بیمار هم چاپ شود").check();
  await page.getByRole("button",{name:"ثبت یادداشت",exact:true}).click();
  await ui("cashier-checkout").click();
  await expect(ui("print-receipt")).toHaveCount(2);
  await ui("print-group").click();
  await expect(ui("receipt-preview")).toContainText("آوا گروهی");
  await expect(ui("receipt-preview")).toContainText("شادی گروهی");
  await expect(ui("receipt-preview")).toContainText("پیام چاپ آزمایشی");
  await page.keyboard.press("Escape");
  await ui("print-receipt").last().click();
  await expect(ui("receipt-preview")).not.toContainText("پیام چاپ آزمایشی");
});
