import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { bff, loginAs, receptionistCreds } from "./ops-helpers";

const login = (account: string) => ({
  login: account,
  password: receptionistCreds().password,
});

test("reception can browse two full pages of Persian appointments", async ({ page }) => {
  await loginAs(page, receptionistCreds());
  await page.goto("/appointments?view=list");
  await page.getByTestId("list-limit").selectOption("25");
  await expect(page.getByTestId("appointment-row")).toHaveCount(25);
  await expect(page.getByTestId("pagination-summary")).toHaveText("1–25 از 50");
  await page.getByTestId("pagination-next").click();
  await expect(page.getByTestId("pagination-summary")).toHaveText("26–50 از 50");
  await expect(page.getByTestId("appointment-row")).toHaveCount(25);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await page.screenshot({path: test.info().outputPath("acceptance-appointments.png")});
});

for (const [account, count] of [["desk.rehab", 10], ["desk.multi", 20], ["clinician", 5]] as const) {
  test(`${account} appointment list is permission scoped`, async ({ page }) => {
    await loginAs(page, login(account));
    await page.goto("/appointments?view=list");
    await expect(page.getByTestId("appointment-row")).toHaveCount(count);
  });
}

test("cashier sees realized shares backed by recorded cases", async ({ page }) => {
  await loginAs(page, login("cashier"));
  await page.goto("/finance/shares");
  const report = page.getByTestId("practitioner-share-report");
  await expect(report.getByRole("cell", { name: "تمرین‌درمانی", exact: true })).toHaveCount(2);
  await expect(report.getByRole("cell", { name: "257,500", exact: true })).toBeVisible();
  await expect(report.getByRole("cell", { name: "127,500", exact: true })).toHaveCount(2);
  await expect(report.getByRole("cell", { name: "-12,500", exact: true }).locator("bdi"))
    .toHaveAttribute("dir", "ltr");
  await page.screenshot({path: test.info().outputPath("acceptance-finance-shares.png")});
});

test("inventory staff can release eligible stock but cannot release expired stock", async ({ page }) => {
  await loginAs(page, login("stock"));
  await page.setViewportSize({width: 860, height: 900});
  await page.goto("/ops");
  const search = page.getByTestId("inventory-search");
  await search.fill("چسب-بازرسی");
  const lot = page.getByTestId("inventory-lot");
  await expect(lot).toHaveCount(1);
  await lot.getByTestId("lot-inspect").click();
  await page.getByTestId("inventory-inspection").getByRole("button").click();
  await page.getByRole("option", {name: "قابل استفاده و رفع قرنطینه"}).click();
  await page.getByTestId("inventory-operation-dialog").getByRole("textbox").fill("بسته‌بندی سالم است");
  await page.getByTestId("inventory-operation-confirm").click();
  await expect(page.getByTestId("inventory-action-success")).toBeVisible();
  await search.fill("ژل-منقضی");
  await expect(lot).toContainText("ژل-منقضی");
  await lot.getByTestId("lot-inspect").click();
  await page.getByTestId("inventory-inspection").getByRole("button").click();
  await expect(page.getByRole("option", {name: "قابل استفاده و رفع قرنطینه"})).toHaveCount(0);
  await page.screenshot({path: test.info().outputPath("acceptance-inventory.png")});
  const finance = await bff(page, "GET", "/api/v1/finance/invoices");
  expect(finance.status).toBe(403);
});

test("the dashboard distinguishes unpaid, partially paid, and paid appointment invoices", async ({ page }) => {
  await loginAs(page, receptionistCreds());
  await page.goto("/dashboard");
  const schedule = page.getByTestId("today-schedule");
  await schedule.getByTestId("dashboard-day-page-size-select").getByRole("button").click();
  await page.getByRole("option", {name: "50", exact: true}).click();
  const status = schedule.getByTestId("finance-status-cell");
  await expect(status.locator('[data-finance-tone="paid"]')).toHaveCount(1);
  await expect(status.locator('[data-finance-tone="partial"]')).toHaveText("پرداخت ناقص");
  await expect(status.locator('[data-finance-tone="unpaid"]')).toHaveCount(2);
  await schedule.screenshot({path: test.info().outputPath("acceptance-dashboard-finance.png")});
});

async function caseTarget(id: string) {
  const file = path.join(process.env.BETA01B_ARTIFACT_DIR ?? "", "demo_dataset_manifest.json");
  const manifest: {acceptance_cases: {id: string; target: string}[]} = JSON.parse(await readFile(file, "utf8"));
  const entry = manifest.acceptance_cases.find(item => item.id === id);
  if (!entry?.target) throw new Error(`Missing acceptance case target ${id}`);
  return entry.target;
}

test("a second therapist reads the course team's seeded note from their own appointment", async ({ page }) => {
  await loginAs(page, login("clinician.peer"));
  const noteTarget = await caseTarget("NOTE-PEER");
  await page.goto(noteTarget);
  await page.getByTestId("clinical-encounter-toggle").click();
  await expect(page.getByTestId("clinical-notes")).toContainText("ادامه تمرین‌های خانگی");
  await page.screenshot({path: test.info().outputPath("acceptance-shared-course.png")});
});

test("the guide links to the existing cash credit and reconciles a 500 toman application", async ({ page }) => {
  await loginAs(page, login("cashier"));
  const target = await caseTarget("FIN-CREDIT");
  await page.goto(target);
  const credit = page.getByTestId("invoice-patient-credit");
  await credit.getByRole("button", {name:"تخصیص اعتبار بیمار", exact:true}).click();
  await credit.getByTestId("credit-receipt").getByRole("button").click();
  await page.getByRole("option", {name: /ACCEPTANCE-CREDIT-01.*70,000/}).click();
  await credit.getByTestId("credit-line").getByRole("button").click();
  await page.getByTestId("credit-line-panel").getByRole("option", {name:"تمرین‌درمانی"}).click();
  await credit.getByLabel("مبلغ اعتبار (تومان)").fill("500");
  await page.screenshot({path: test.info().outputPath("acceptance-existing-credit.png")});
  await credit.getByRole("button", {name:"ثبت تخصیص اعتبار"}).click();
  await expect(page.getByText("اعتبار بیمار تخصیص یافت")).toBeVisible();
  const id = new URL(target, "http://localhost").searchParams.get("invoice");
  const detail = await bff(page, "GET", `/api/v1/finance/invoices/${id}`);
  expect(detail.body?.outstanding).toBe(195_000);
  const remaining = await bff(page, "GET", `/api/v1/finance/invoices/${id}/credit`);
  expect(remaining.body?.items).toEqual(expect.arrayContaining([
    expect.objectContaining({receipt_number: "ACCEPTANCE-CREDIT-01", available_irr: "65000"}),
  ]));
});
