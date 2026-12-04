import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { bff, loginAs, receptionistCreds } from "./ops-helpers";

async function seededAppointment(id: string) {
  const file = path.join(process.env.BETA01B_ARTIFACT_DIR ?? "", "demo_dataset_manifest.json");
  const {acceptance_cases}: {acceptance_cases:{id:string; target:string}[]} = JSON.parse(await readFile(file,"utf8"));
  const entry = acceptance_cases.find(row => row.id === id);
  if (!entry?.target) throw new Error(`Fixture ${id} is missing`);
  const url = new URL(entry.target, "http://localhost");
  const appointment = url.searchParams.get("open");
  if (!appointment) throw new Error(`Fixture ${id} has no appointment`);
  const day = url.searchParams.get("date");
  url.searchParams.delete("open");
  return { appointment, day, list: url.pathname + url.search };
}

async function openFinancialDrawer(page: Page, id: string) {
  const entry = await seededAppointment(id);
  await page.goto(entry.list);
  const row = page.getByTestId("appointment-row").and(page.locator(`[data-row-key="${entry.appointment}"]`));
  await row.getByTestId("list-open-finance").click();
  return page.getByTestId("appointment-finance-drawer");
}

test("actual 750,000 IRR receipt reconciles through dashboard, invoice and drawer", async ({ page }, info) => {
  await loginAs(page,receptionistCreds());
  const entry = await seededAppointment("FIN-12");
  const day = entry.day;
  const start = new Date(`${day}T00:00:00+03:30`);
  const end = new Date(start.getTime()+86_400_000);
  const params = new URLSearchParams({start_at_utc:start.toISOString(), end_at_utc:end.toISOString(), financial_status:"REFUND_PENDING"});
  const dashboard = await bff(page,"GET",`/api/v1/dashboard/day?${params}`);
  expect(dashboard.status).toBe(200);
  expect(dashboard.body?.items).toEqual([
    expect.objectContaining({appointment_id:entry.appointment, financial_status_code:"REFUND_PENDING", outstanding_irr:750_000}),
  ]);
  const list = await bff(page,"GET",`/api/v1/finance/invoices?appointment_id=${entry.appointment}`);
  const invoice = (list.body?.items as {id:string}[])[0];
  const detail = await bff(page,"GET",`/api/v1/finance/invoices/${invoice.id}`);
  expect(detail.body).toMatchObject({
    received_attributed_total:750_000, refunded_total:57_000, allocated_total:0,
    outstanding:750_000, pending_refund_irr:693_000, financial_status:"REFUND_PENDING",
  });
  const drawer = await openFinancialDrawer(page,"FIN-12");
  for (const [label, amount] of Object.entries({
    received:"75,000", refunded:"5,700", "net-received":"69,300", allocated:"0",
    outstanding:"75,000", pending:"69,300",
  })) {
    await expect(drawer.getByTestId(`finance-drawer-${label}`)).toHaveText(`${amount} تومان`);
  }
  await expect(drawer.getByTestId("finance-drawer-refund")).toHaveText("ثبت بازپرداخت باقی‌مانده");
  await drawer.getByTestId("finance-drawer-pending").scrollIntoViewIfNeeded();
  await page.screenshot({path:info.outputPath("after-refund-reconciliation.png")});
});

test("refund presentation distinguishes full, partial and a no-charge service", async ({ page }, info) => {
  await loginAs(page,receptionistCreds());
  for (const [id,label,shot] of [
    ["FIN-07","بازپرداخت جزئی","partial-refund"],
    ["FIN-13","بازپرداخت کامل","full-refund"],
    ["FIN-14","بدون هزینه","no-charge"],
  ]) {
    const drawer = await openFinancialDrawer(page,id);
    await expect(drawer.getByTestId("finance-drawer-status")).toHaveText(label);
    if (id === "FIN-13") await expect(drawer.getByTestId("finance-drawer-net-received")).toHaveText("0 تومان");
    await drawer.getByTestId("finance-drawer-status").scrollIntoViewIfNeeded();
    await page.screenshot({path:info.outputPath(`${shot}.png`)});
  }
});

test.describe("financial warning input modes", () => {
  test.use({hasTouch:true});
  test("the warning is separate from quick actions and works with hover, focus and touch", async ({page},info) => {
    await loginAs(page,receptionistCreds());
    const entry = await seededAppointment("FIN-12");
    await page.goto("/dashboard");
    const schedule = page.getByTestId("today-schedule");
    await schedule.getByTestId("dashboard-day-page-size-select").getByRole("button").click();
    await page.getByRole("option", {name:"50",exact:true}).click();
    const row = page.getByTestId("dashboard-row").and(page.locator(`[data-row-key="${entry.appointment}"]`));
    const warning = row.getByTestId("finance-review-warn");
    const quick = row.getByTestId("dashboard-open-finance");
    const tip = page.getByTestId("finance-review-tooltip");
    await warning.scrollIntoViewIfNeeded();
    await warning.hover();
    await expect(tip).toContainText("هم ماندهٔ صورتحساب");
    await page.keyboard.press("Escape");
    await expect(tip).toBeHidden();
    await quick.focus();
    await page.keyboard.press("Tab");
    await expect(warning).toBeFocused();
    await expect(tip).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tip).toBeHidden();
    await warning.tap();
    await expect(tip).toBeVisible();
    await expect(quick).toHaveAttribute("aria-expanded","false");
    await page.screenshot({path:info.outputPath("financial-warning.png")});
    await page.keyboard.press("Escape");
    await quick.click();
    await expect(page.getByTestId("finance-status-panel")).toBeVisible();
  });
});

test("completed and cancelled rows use one icon and keep details reachable", async ({page},info) => {
  await loginAs(page,receptionistCreds());
  const entry = await seededAppointment("FIN-07");
  await page.goto(entry.list);
  for (const status of ["completed","cancelled"]) {
    const statusLocator = page.locator(`[data-presentation="${status}"]`);
    const row = page.getByTestId("appointment-row").filter({has:statusLocator}).first();
    await expect(row.getByTestId("ops-status-badge").locator("svg")).toHaveCount(1);
    await row.getByTestId("appointment-open").click();
    const drawer = page.getByTestId("appointment-dialog");
    await expect(drawer.getByTestId("appointment-status").getByTestId("ops-status-badge"))
      .toHaveAttribute("data-presentation", status);
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
  }
  await page.locator('[data-presentation="cancelled"]').first().scrollIntoViewIfNeeded();
  await page.screenshot({path:info.outputPath("terminal-statuses.png")});
});

test.describe("compact UNKNOWN finance badge", () => {
  test.use({ hasTouch: true });
  test("shows one warning inside the badge and keeps the financial workflow accessible", async ({ page }, info) => {
    await loginAs(page, receptionistCreds());
    const row = page.getByTestId("dashboard-row").filter({
      has: page.getByRole("button", { name: "وضعیت مالی نامشخص", exact: true }),
    }).filter({ has: page.getByTestId("finance-review-warn") }).first();
    const size = page.getByTestId("dashboard-day-page-size-select");
    await size.getByRole("button").click();
    await page.getByRole("option", { name: "50", exact: true }).click();
    const cell = row.getByTestId("finance-status-cell");
    const badge = cell.locator(".ds-finance-status-label");
    const warning = badge.getByTestId("finance-review-warn");
    const quick = badge.getByTestId("dashboard-open-finance");
    const tip = page.getByTestId("finance-review-tooltip");
    await expect(row.getByTestId("finance-review-warn")).toHaveCount(1);
    await expect(badge.locator("svg")).toHaveCount(2);
    await expect(badge).toHaveCSS("white-space", "nowrap");
    expect(await badge.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await badge.evaluate((element) => element.getBoundingClientRect().height)).toBeLessThan(34);
    await warning.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("unknown-badge.png") });
    await badge.screenshot({ path: info.outputPath("unknown-badge-close-up.png") });

    await warning.hover();
    await expect(tip).toContainText("ردیف مالی فعالی برای این نوبت یافت نشد.");
    await page.keyboard.press("Escape");
    await expect(tip).toBeHidden();
    await quick.focus();
    await page.keyboard.press("Tab");
    await expect(warning).toBeFocused();
    await expect(tip).toBeVisible();
    await page.keyboard.press("Escape");
    await warning.tap();
    await expect(tip).toBeVisible();
    await page.screenshot({ path: info.outputPath("unknown-badge-explanation.png") });
    await page.keyboard.press("Escape");
    await quick.click();
    await page.getByTestId("finance-quick-MORE").click();
    await expect(page.getByTestId("appointment-finance-drawer")).toBeVisible();

    const id = await row.getAttribute("data-row-key");
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit" });
    const parts = day.formatToParts(new Date());
    const date = parts.filter(({ type }) => type !== "literal").map(({ value }) => value).join("-");
    await page.goto(`/appointments?view=list&date=${date}`);
    const listRow = page.getByTestId("appointment-row").and(page.locator(`[data-row-key="${id}"]`));
    await expect(listRow.locator(".ds-finance-status-label").getByTestId("finance-review-warn")).toBeVisible();
    await expect(listRow.getByTestId("finance-review-warn")).toHaveCount(1);
  });
});
