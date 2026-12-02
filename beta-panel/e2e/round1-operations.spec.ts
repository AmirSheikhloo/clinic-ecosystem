import { expect, test, type Page } from "@playwright/test";
import { requireCreds } from "./helpers";
import { bff, credsFromEnv, loginAs } from "./ops-helpers";

async function choose(page: Page, id: string, label: string) {
  await page.getByTestId(id).getByRole("button").click();
  await page.getByTestId(id + "-panel").getByRole("option", {name:label}).click();
}

test("finance custom Jalali range and dashboard report read recorded facts", async ({page}) => {
  requireCreds();
  await loginAs(page,credsFromEnv("OWNER"),"owner");
  await page.goto("/finance");
  await page.getByTestId("finance-period-custom").click();
  await expect(page.getByTestId("finance-period-start")).toBeVisible();
  const response = page.waitForResponse(r=>r.url().includes("/api/v1/finance/performance?") &&
    r.url().includes("dimension=service") && r.ok());
  await choose(page,"finance-performance-group","خدمت");
  const report = await (await response).json();
  expect(Array.isArray(report.items)).toBe(true);
  await expect(page.getByRole("heading",{name:"گردش نقدی و پرداخت بر اساس زمان تراکنش"})).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button",{name:"خروجی عملکرد CSV"}).click();
  expect((await download).suggestedFilename()).toBe("clinic-performance-irr.csv");
  await page.getByTestId("finance-performance").screenshot({path:test.info().outputPath("finance-performance.png")});
  await page.goto("/dashboard");
  await expect(page.getByTestId("dashboard-financial-today")).toBeVisible();
  await expect(page.getByRole("heading",{name:"بیماران جدید امروز"})).toBeVisible();
  await expect(page.getByTestId("dashboard-finance-comparison")).toContainText("ناخالص بازهٔ هم‌طول قبلی");
  await expect(page.getByTestId("dashboard-recorded-shares")).toContainText("امروز سهمی ثبت نشده است.");
  await expect(page.getByTestId("dashboard-stock-alerts")).toContainText("بستهٔ منقضی با موجودی");
  await page.getByTestId("dashboard-stock-alerts").scrollIntoViewIfNeeded();
  await page.screenshot({path:test.info().outputPath("management-operational-alerts.png")});
  await page.getByTestId("dashboard-role-details").screenshot({path:test.info().outputPath("management-dashboard.png")});
});

test("stock quarantine inspection restores a usable lot", async ({page}) => {
  requireCreds();
  await loginAs(page,credsFromEnv("MANAGER"),"manager");
  await page.goto("/ops");
  const code = "INSP-" + Date.now();
  const created = await bff(page,"POST","/api/v1/ops/inventory/items",{
    headers:{"Idempotency-Key":code+"-item"},body:{item_code:code,item_name:"کالای قابل بازرسی",
      unit_code:"EA",quantity_scale:0,is_lot_tracked:true,requires_expiry:false}});
  expect(created.status).toBe(200);
  const lot = await bff(page,"POST","/api/v1/ops/inventory/receipts",{
    headers:{"Idempotency-Key":code+"-receipt"},body:{item_id:created.body?.id,lot_code:code,quantity:3,reason_code:"INTAKE"}});
  expect(lot.status).toBe(200);
  await page.reload();
  await page.getByTestId("inventory-search").fill(code);
  const row = page.getByTestId("inventory-lot").filter({hasText:code});
  await row.getByTestId("lot-quarantine").click();
  await page.getByTestId("inventory-operation-reason").fill("بررسی آزمایشی");
  await page.getByTestId("inventory-operation-confirm").click();
  await row.getByTestId("lot-inspect").click();
  await choose(page,"inventory-inspection","قابل استفاده و رفع قرنطینه");
  await page.getByTestId("inventory-operation-reason").fill("سالم پس از بازرسی");
  await page.setViewportSize({width:430,height:932});
  await page.screenshot({path:test.info().outputPath("inventory-inspection-mobile.png")});
  await page.getByTestId("inventory-operation-confirm").click();
  await expect(row.getByTestId("lot-quarantine")).toBeVisible();
  await expect(row.getByTestId("lot-inspect")).toHaveCount(0);
});
