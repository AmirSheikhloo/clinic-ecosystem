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
