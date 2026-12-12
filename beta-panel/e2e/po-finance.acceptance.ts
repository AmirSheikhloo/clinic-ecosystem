import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { bff, credsFromEnv, loginAs, receptionistCreds } from "./ops-helpers";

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
    refunded:"5,700", outstanding:"75,000", pending:"69,300",
  })) {
    await expect(drawer.getByTestId(`finance-drawer-${label}`)).toHaveText(`${amount} تومان`);
  }
  await expect(drawer.getByTestId("finance-drawer-accounting")).toHaveCount(0);
  await expect(drawer.getByTestId("finance-drawer-refund")).toHaveText("ثبت بازپرداخت باقی‌مانده");
  await drawer.getByTestId("finance-drawer-pending").scrollIntoViewIfNeeded();
  await page.screenshot({path:info.outputPath("after-refund-reconciliation.png")});
  await expect(drawer.getByTestId("finance-timeline-amount").filter({hasText:"-5,700"})).toBeVisible();
  await drawer.getByTestId("finance-drawer-payments").scrollIntoViewIfNeeded();
  await page.screenshot({path:info.outputPath("transaction-timeline.png")});
  const allocations = detail.body?.allocations as { receipt_number: string }[];
  await expect(drawer.getByText(allocations[0].receipt_number, { exact: true })).toHaveCount(0);
  await drawer.getByTestId("finance-drawer-full-invoice").click();
  await page.getByTestId("tab-invoice-accounting").click();
  const accounting = page.getByTestId("finance-invoice-accounting");
  for (const [label, amount] of Object.entries({
    "دریافت مستقیم برای صورتحساب":"75,000", "خالص وجه پس از بازپرداخت":"69,300", "مبلغ تسویه‌شدهٔ صورتحساب":"0",
  })) {
    await expect(accounting.locator("div").filter({ has: page.getByText(label, { exact: true }) })).toContainText(`${amount} تومان`);
  }
  await page.screenshot({path:info.outputPath("advanced-accounting.png")});
  await page.getByTestId("tab-invoice-activity").click();
  const receipt = page.getByTestId("finance-receipt-history").locator("details").filter({ hasText: allocations[0].receipt_number }).first();
  await receipt.locator("summary").click();
  await expect(receipt.getByText(allocations[0].receipt_number, { exact: true })).toBeVisible();
  const byReceipt = await bff(page, "GET", `/api/v1/finance/invoices?reference=${encodeURIComponent(allocations[0].receipt_number)}`);
  expect(byReceipt.body?.items).toEqual([expect.objectContaining({ id: invoice.id })]);
});

test("refund presentation distinguishes full, partial and a no-charge service", async ({ page }, info) => {
  await loginAs(page,receptionistCreds());
  for (const [id,label,shot] of [
    ["FIN-07","بازپرداخت جزئی","partial-refund"],
    ["FIN-03","پرداخت‌شده","paid"],
    ["FIN-01","پرداخت ناقص","partially-paid"],
    ["FIN-13","بازپرداخت کامل","full-refund"],
    ["FIN-14","بدون هزینه","no-charge"],
  ]) {
    const drawer = await openFinancialDrawer(page,id);
    await expect(drawer.getByTestId("finance-drawer-status")).toHaveText(label);
    if (id === "FIN-13") {
      await expect(drawer.getByTestId("finance-drawer-pending")).toHaveText("0 تومان");
    }
    if (id === "FIN-14") await expect(drawer.getByTestId("finance-drawer-payments")).toHaveCount(0);
    await drawer.getByTestId("finance-drawer-status").scrollIntoViewIfNeeded();
    await page.screenshot({path:info.outputPath(`${shot}.png`)});
    if (id === "FIN-13") {
      await drawer.getByTestId("finance-drawer-full-invoice").click();
      await page.getByTestId("tab-invoice-accounting").click();
      await expect(page.getByTestId("finance-invoice-accounting").locator("div")
        .filter({ has: page.getByText("خالص وجه پس از بازپرداخت", { exact: true }) })).toContainText("0 تومان");
    }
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
    await page.getByRole("option", {name:"50",exact:true}).click({ timeout: 8000 });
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

test.describe("compact financial reconciliation badge", () => {
  test.use({ hasTouch: true });
  test("shows one warning inside the badge and keeps the financial workflow accessible", async ({ page }, info) => {
    await loginAs(page, receptionistCreds());
    const entry = await seededAppointment("FIN-UNKNOWN");
    await page.goto(entry.list);
    const row = page.getByTestId("appointment-row").and(page.locator(`[data-row-key="${entry.appointment}"]`));
    const cell = row.getByTestId("finance-status-cell");
    const badge = cell.locator(".ds-finance-status-label");
    const warning = badge.getByTestId("finance-review-warn");
    const quick = row.getByTestId("list-open-finance");
    const tip = page.getByTestId("finance-review-tooltip");
    await expect(badge).toContainText("نیازمند رسیدگی مالی");
    await expect(row.getByTestId("finance-review-warn")).toHaveCount(1);
    await expect(badge.locator("svg")).toHaveCount(1);
    await expect(badge).toHaveCSS("white-space", "nowrap");
    expect(await badge.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await badge.evaluate((element) => element.getBoundingClientRect().height)).toBeLessThan(34);
    await warning.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("unknown-badge.png") });
    await badge.screenshot({ path: info.outputPath("unknown-badge-close-up.png") });

    await warning.hover();
    await expect(tip).toContainText("برای نوبت انجام‌شده ردیف مالی فعالی یافت نشد.");
    await page.keyboard.press("Escape");
    await expect(tip).toBeHidden();
    await warning.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(warning).toBeFocused();
    await expect(tip).toBeVisible();
    await page.keyboard.press("Escape");
    await warning.tap();
    await expect(tip).toBeVisible();
    await page.screenshot({ path: info.outputPath("unknown-badge-explanation.png") });
    await page.keyboard.press("Escape");
    await quick.click();
    const drawer = page.getByTestId("appointment-finance-drawer");
    await expect(drawer.getByTestId("finance-drawer-empty")).toContainText("ردیف معتبر");
    await expect(drawer.getByTestId("finance-drawer-refund")).toHaveCount(0);
    await page.keyboard.press("Escape");

    const columns = row.getByRole("cell");
    for (const column of [columns.nth(2), columns.nth(3)]) {
      expect((await column.boundingBox())!.width).toBeGreaterThan(112);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  });
});


test("a missing draft is resolved once for a future appointment, while historical prices stay protected", async ({ page }, info) => {
  await loginAs(page, credsFromEnv("OWNER"));
  const historical = await openFinancialDrawer(page, "FIN-UNKNOWN");
  await expect(historical.getByText("مبلغ مورد توافق", { exact: false })).toBeVisible();
  await expect(historical.getByTestId("finance-drawer-create-draft")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("historical-missing-invoice.png") });

  const entry = await seededAppointment("FIN-FUTURE-DRAFT");
  const drawer = await openFinancialDrawer(page, "FIN-FUTURE-DRAFT");
  const create = drawer.getByTestId("finance-drawer-create-draft");
  await expect(create).toBeEnabled();
  await drawer.getByTestId("finance-drawer-agree-tariff").click();
  await expect(drawer.getByTestId("finance-draft-quote")).toContainText("مبلغ توافق‌شده");
  await expect(drawer.getByTestId("finance-drawer-agree-tariff")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("future-invoice-quote.png") });
  const creation = page.waitForResponse((response) => response.url().endsWith(`/finance/appointments/${entry.appointment}/draft`));
  await create.click();
  const created = await creation;
  expect(created.ok()).toBe(true);
  const invoice = await created.json() as { id: string };
  const draftHeaders = await created.request().allHeaders();
  const draftBody = created.request().postDataJSON();
  const path = `/api/v1/finance/appointments/${entry.appointment}/draft`;
  const replay = await bff(page, "POST", path, { body: draftBody, headers: { "idempotency-key": draftHeaders["idempotency-key"] } });
  expect(replay.body).toMatchObject({ id: invoice.id, replayed: true });
  const duplicate = await bff(page, "POST", path, { body: draftBody, headers: { "idempotency-key": "duplicate-draft-" + entry.appointment } });
  expect(duplicate.status).toBe(409);

  await expect(drawer.getByTestId("finance-drawer-pay-card-transfer")).toHaveCount(0);
  await drawer.getByTestId("finance-drawer-post").click();
  const payment = drawer.getByTestId("finance-drawer-pay-card-transfer");
  await expect(payment).toBeEnabled();
  await expect(drawer.getByTestId("finance-drawer-payments")).toHaveCount(0);
  const controls = ["pay-pos", "pay-cash", "pay-card-transfer", "adjust"].map(name =>
    drawer.getByTestId(`finance-drawer-${name}`));
  const [pos, cash, card, discount] = await Promise.all(controls.map(control => control.boundingBox()));
  expect(pos!.x).toBeGreaterThan(cash!.x);
  expect(card!.x).toBeGreaterThan(discount!.x);
  expect(Math.abs(pos!.y - cash!.y)).toBeLessThan(1);
  expect(Math.abs(card!.y - discount!.y)).toBeLessThan(1);
  expect(card!.y).toBeGreaterThan(pos!.y);
  for (const box of [cash!, card!, discount!]) {
    expect(Math.abs(box.width - pos!.width)).toBeLessThan(1);
    expect(Math.abs(box.height - pos!.height)).toBeLessThan(1);
  }
  await page.screenshot({ path: info.outputPath("future-invoice-posted.png") });
  const scrollBody = drawer.locator(".ds-dialog-body");
  const beforeToast = await scrollBody.boundingBox();
  await payment.click();
  await expect(drawer.getByTestId("finance-drawer-status")).toHaveText("پرداخت‌شده");
  await expect(drawer.getByTestId("finance-drawer-outstanding")).toHaveText("0 تومان");
  const toast = drawer.getByTestId("toast-item").filter({ hasText: "ثبت شد" }).last();
  await expect(toast).toBeVisible();
  const duringToast = await scrollBody.boundingBox();
  expect(Math.abs(duringToast!.y - beforeToast!.y)).toBeLessThan(.5);
  expect(Math.abs(duringToast!.height - beforeToast!.height)).toBeLessThan(.5);
  expect((await toast.boundingBox())!.x).toBeGreaterThan((await drawer.boundingBox())!.width);
  const closeToast = toast.getByRole("button", { name: "بستن اعلان" });
  await toast.hover();
  const progress = toast.getByTestId("toast-progress");
  const pausedScale = await progress.evaluate(bar => getComputedStyle(bar).transform);
  await closeToast.focus();
  await page.mouse.move(1000, 500);
  await page.waitForTimeout(200);
  await expect(progress).toHaveCSS("transform", pausedScale);
  await page.screenshot({ path: info.outputPath("finance-drawer-payment-toast.png") });
  const scrolled = await scrollBody.evaluate(body => body.scrollTop);
  await closeToast.evaluate(button => button.blur());
  await expect(toast).toHaveCount(0, { timeout: 5000 });
  expect(await scrollBody.evaluate(body => body.scrollTop)).toBe(scrolled);
  const afterToast = await scrollBody.boundingBox();
  expect(Math.abs(afterToast!.y - duringToast!.y)).toBeLessThan(.5);
  expect(Math.abs(afterToast!.height - duringToast!.height)).toBeLessThan(.5);
  const read = await bff(page, "GET", `/api/v1/finance/invoices?appointment_id=${entry.appointment}`);
  expect(read.body?.items).toEqual([expect.objectContaining({ id: invoice.id, status: "POSTED", outstanding: 0 })]);
});

test("a seeded ordinary historical appointment invoices its frozen amount", async ({ page }, info) => {
  await loginAs(page, credsFromEnv("OWNER"));
  const entry = await seededAppointment("FIN-PRESERVED-PRICE");
  const drawer = await openFinancialDrawer(page, "FIN-PRESERVED-PRICE");
  await expect(drawer.getByTestId("finance-draft-quote")).toContainText("75,000 تومان");
  await page.screenshot({ path: info.outputPath("appointment-frozen-charge.png"), animations: "disabled" });
  await drawer.getByTestId("finance-drawer-create-draft").click();
  await expect(drawer.getByTestId("finance-drawer-post")).toBeEnabled();
  const found = await bff(page, "GET", `/api/v1/finance/invoices?appointment_id=${entry.appointment}`);
  expect(found.body?.items).toEqual([expect.objectContaining({ status: "DRAFT", patient_payable_total: 750_000,
    received_attributed_total: 0 })]);
});

test("blocked correction preserves linked facts and shows only authorized exceptional actions", async ({ page }, info) => {
  await loginAs(page, credsFromEnv("OWNER"));
  await page.setViewportSize({ width: 1024, height: 580 });
  const entry = await seededAppointment("COR-01");
  // Exercise the target-dependent path using an unavailable alternate target.
  // The selected cancellation impact and every mutation still use the real BFF.
  await page.route(`**/api/v1/appointments/${entry.appointment}/correction-impact?target_status=NO_SHOW`,
    route => route.abort("failed"));
  await page.goto(`${entry.list}&open=${entry.appointment}`);
  const details = page.getByTestId("appointment-dialog");
  await details.getByTestId("appointment-correct-status").click();
  await page.getByTestId("appointment-correct-target").getByRole("button").click();
  await page.getByTestId("appointment-correct-target-panel").getByRole("option", { name: "لغوشده", exact: true }).click();
  const panel = page.getByTestId("appointment-correct-panel");
  await expect(panel.getByTestId("correction-blocker")).toContainText("سوابق وابسته");
  await expect(panel.getByTestId("appointment-correct-submit")).toHaveCount(0);
  await expect(panel.getByTestId("appointment-correct-reason")).toHaveCount(0);
  const effects = panel.getByRole("button", { name: "آثار اصلاح وضعیت" });
  await expect(effects).toHaveAttribute("aria-expanded", "true");
  const controls = panel.getByTestId("correction-actions").locator("a, button");
  const geometry = await controls.evaluateAll(nodes => nodes.map(node => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return { x, y, width, height };
  }));
  expect(geometry).toHaveLength(3);
  expect(Math.max(...geometry.map(box => box.height)) - Math.min(...geometry.map(box => box.height))).toBeLessThan(.5);
  await effects.click();
  await expect(effects).toHaveAttribute("aria-expanded", "false");
  await page.screenshot({ path: info.outputPath("correction-blocked-collapsed.png") });
  await effects.click();
  await expect(panel.getByRole("region", { name: "آثار اصلاح وضعیت" })).toContainText("تخصیص وجه یا اعتبار");
  await expect(panel.getByRole("region", { name: "آثار اصلاح وضعیت" })).toContainText("جلسهٔ درمانی تکمیل‌شده");
  await page.screenshot({ path: info.outputPath("correction-blocked-effects.png") });
  await expect(page.getByTestId("open-exceptional-review")).toBeVisible();
  await page.getByTestId("correction-review-finance").click();
  const finance = page.getByTestId("appointment-finance-drawer");
  await expect(finance.getByTestId("finance-drawer-status")).toHaveText("پرداخت‌شده");
  await page.screenshot({ path: test.info().outputPath("correction-finance-review.png") });
  const preserved = await bff(page, "GET", `/api/v1/appointments/${entry.appointment}`);
  expect(preserved.body?.status).toBe("COMPLETED");
});

test("a historical draft uses the reviewed document amount and creates no receipt", async ({ page }, info) => {
  await loginAs(page, credsFromEnv("OWNER"));
  const drawer = await openFinancialDrawer(page, "FIN-UNKNOWN");
  await drawer.getByRole("link", { name: "بررسی سند و بازسازی صورتحساب" }).click();
  const review = page.getByTestId("historical-charge-review");
  await expect(review.getByRole("heading", { name: "بازسازی صورتحساب نوبت گذشته" })).toBeVisible();
  await review.getByRole("button", { name: "نوع سند" }).click();
  await page.getByRole("option", { name: "پیشنهاد قیمت امضاشده" }).click();
  await review.getByLabel("مرجع بایگانی سند").fill("پیشنهاد قیمت بایگانی 104");
  await review.getByTestId("historical-charge-date").fill("1400/01/02");
  await review.getByLabel("مبلغ توافق‌شده (تومان)").fill("75000");
  await review.getByLabel("فایل سند بررسی‌شده").setInputFiles({
    name: "synthetic-original-agreement.txt", mimeType: "text/plain",
    buffer: Buffer.from("سند آزمایشی: مبلغ توافق‌شده 750,000 ریال است.", "utf8"),
  });
  await review.getByLabel("دلیل بازسازی صورتحساب").fill("مبلغ از سند اصلی تطبیق داده شد");
  await review.getByRole("checkbox").check();
  await page.screenshot({ path: info.outputPath("historical-charge-evidence.png"), animations: "disabled" });
  const created = page.waitForResponse(response => response.url().endsWith("/evidence-draft"));
  await review.getByRole("button", { name: "ایجاد پیش‌نویس با مبلغ توافق‌شده" }).click();
  const response = await created;
  expect(response.ok(), await response.text()).toBe(true);
  const { id } = await response.json() as { id: string };
  await page.getByTestId("tab-invoice-accounting").click();
  const evidence = page.getByTestId("invoice-historical-evidence");
  await evidence.locator("summary").click();
  await expect(evidence).toContainText("75,000 تومان");
  await expect(evidence).toContainText("پیشنهاد قیمت بایگانی 104");
  const recorded = await bff(page, "GET", `/api/v1/finance/invoices/${id}`);
  expect(recorded.body?.allocations).toEqual([]);
  expect(recorded.body?.historical_evidence).toMatchObject({ agreed_amount_irr: 750_000,
    source_sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
  await page.getByRole("link",{name:"بازگشت به نمای قبلی"}).click();
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("link",{name:"مشاهدهٔ صورتحساب کامل"})).toHaveAttribute("href",`/finance?invoice=${id}`);
});

test("the financial menu offers only ledger-backed refund sources", async ({ page }, info) => {
  await loginAs(page, receptionistCreds());
  await page.goto("/dashboard");
  const schedule = page.getByTestId("today-schedule");
  await schedule.getByTestId("dashboard-day-page-size-select").getByRole("button").click();
  await page.getByRole("option", { name: "50", exact: true }).click();
  for (const [id, refundable] of [["FIN-12", true], ["FIN-13", false]] as const) {
    const entry = await seededAppointment(id);
    const row = page.getByTestId("dashboard-row").and(page.locator(`[data-row-key="${entry.appointment}"]`));
    await row.getByTestId("dashboard-open-finance").click();
    const popover = page.getByTestId("finance-status-panel");
    await expect(popover.getByTestId("finance-quick-MORE")).toBeVisible();
    await expect(popover.getByTestId("finance-quick-REFUND")).toHaveCount(refundable ? 1 : 0);
    await expect(popover.getByTestId("finance-quick-CASH")).toHaveCount(0);
    if (refundable) {
      await page.screenshot({ path: info.outputPath("eligible-refund-menu.png") });
      await popover.getByTestId("finance-quick-REFUND").click();
      const drawer = page.getByTestId("appointment-finance-drawer");
      await expect(drawer.getByTestId("finance-drawer-op")).toBeVisible();
      await expect(drawer.getByTestId("finance-drawer-refund-all")).toContainText("69,300");
    }
    await page.keyboard.press("Escape");
  }
});

test("the full invoice opens from the drawer with an exact copyable reference", async ({ page, context }, info) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await loginAs(page, receptionistCreds());
  const drawer = await openFinancialDrawer(page, "FIN-12");
  await drawer.getByTestId("finance-drawer-full-invoice").click();
  const detail = page.getByTestId("finance-invoice-detail");
  await expect(detail).toBeVisible();
  await expect(detail.getByRole("heading", { name: "جزئیات صورتحساب" })).toBeFocused();
  const invoiceId = new URL(page.url()).searchParams.get("invoice");
  const data = await bff(page, "GET", `/api/v1/finance/invoices/${invoiceId}`);
  expect(data.status).toBe(200);
  const exact = data.body?.invoice_number || invoiceId;
  await page.getByTestId("tab-invoice-accounting").click();
  await expect(detail.getByTestId("invoice-reference")).toHaveText(String(exact));
  await detail.getByRole("button", { name: "کپی شناسه" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(exact);
  await expect(detail.getByText("مبلغ تسویه‌شدهٔ صورتحساب")).toBeVisible();
  await expect(detail.getByText("خالص وجه پس از بازپرداخت")).toBeVisible();
  await detail.screenshot({ path: info.outputPath("full-invoice-accounting.png") });
});

for (const width of [390, 1440]) {
  test(`focused invoice exposes one notes workspace and an accessible service selector at ${width}px`, async ({ page }, info) => {
    await loginAs(page, credsFromEnv("OWNER"));
    await page.setViewportSize({ width, height: width === 390 ? 640 : 920 });
    const drawer = await openFinancialDrawer(page, "FIN-12");
    await drawer.getByTestId("finance-drawer-full-invoice").click();
    const workspace = page.getByTestId("finance-invoice-detail");
    await expect(workspace).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.getByTestId("finance-invoices")).toBeHidden();
    await expect(workspace.getByTestId("invoice-patient-name")).not.toBeEmpty();
    await expect(workspace.getByTestId("finance-invoice-metrics")).toContainText("69,300");
    await expect(workspace.getByRole("table", { name: "ردیف‌های فعال صورتحساب" })).toBeVisible();
    await expect(workspace.getByRole("tab", { name: "گردش مالی" })).toHaveAttribute("aria-selected", "true");
    await expect(workspace.getByRole("tabpanel")).toHaveCount(1);
    await page.screenshot({ path: info.outputPath(`invoice-activity-${width}.png`) });

    await workspace.getByTestId("invoice-settlement").locator("summary").click();
    const selector = workspace.getByTestId("finance-adj-line").getByRole("button");
    await selector.focus();
    await selector.press("ArrowDown");
    const listbox = page.getByRole("listbox", { name: "ردیف خدمت" });
    await expect(listbox.getByRole("option", { selected: true })).toBeFocused();
    await page.screenshot({ path: info.outputPath(`invoice-service-selector-${width}.png`) });
    await page.keyboard.press("Escape");
    await expect(selector).toBeFocused();

    const tabs = workspace.getByRole("tablist", { name: "بخش‌های صورتحساب" });
    await tabs.getByRole("tab", { name: "گردش مالی" }).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(tabs.getByRole("tab", { name: "جزئیات حسابداری" })).toBeFocused();
    await expect(workspace.getByTestId("finance-invoice-accounting")).toBeVisible();
    await expect(workspace.getByTestId("finance-invoice-accounting")).toContainText("برگشت تخصیص");
    await page.screenshot({ path: info.outputPath(`invoice-accounting-${width}.png`) });

    if (width === 1440) {
      const invoiceId = new URL(page.url()).searchParams.get("invoice");
      const before = await bff(page, "GET", `/api/v1/finance/invoices/${invoiceId}`);
      await workspace.getByTestId("invoice-print").locator("summary").click();
      await workspace.getByTestId("printer-name").fill("چاپگر شبیه‌سازی پذیرش");
      await workspace.getByTestId("printer-test").click();
      await expect(workspace.getByTestId("printer-status")).toContainText("چاپ آزمایشی موفق");
      const snapshot = page.waitForResponse(response => response.url().endsWith(`/${invoiceId}/print-snapshot`));
      await workspace.getByTestId("printer-print").click();
      expect((await snapshot).ok()).toBe(true);
      await expect(workspace.getByTestId("printer-status")).toContainText("سرور");
      const after = await bff(page, "GET", `/api/v1/finance/invoices/${invoiceId}`);
      expect(after.body).toEqual(before.body);
      await tabs.getByRole("tab", { name: "جزئیات حسابداری" }).focus();
    }
    await page.keyboard.press("End");
    await expect(tabs.getByRole("tab", { name: "یادداشت‌های مالی" })).toBeFocused();
    await expect(workspace.getByTestId("invoice-notes")).toHaveCount(1);
    await expect(workspace.getByTestId("invoice-notes")).toBeVisible();
    await expect(workspace.getByRole("button", { name: "یادداشت مالی", exact: true })).toHaveCount(0);
    await expect(workspace.getByRole("button", { name: "ثبت یادداشت مالی" })).toBeVisible();
    const layout = await workspace.evaluate(node => {
      const table = node.querySelector(".ds-invoice-line-table")!;
      const bounds = node.getBoundingClientRect();
      return { width: document.documentElement.clientWidth, pageWidth: document.documentElement.scrollWidth,
        left: bounds.left, right: bounds.right, widthOfTable: table.clientWidth, widthOfTableContent: table.scrollWidth };
    });
    expect(layout.pageWidth).toBeLessThanOrEqual(layout.width);
    expect(layout.left).toBeGreaterThanOrEqual(0);
    expect(layout.right).toBeLessThanOrEqual(layout.width);
    if (width === 390) expect(layout.widthOfTableContent).toBeGreaterThan(layout.widthOfTable);
    await info.attach("invoice-width", { body: JSON.stringify(layout), contentType: "application/json" });
    await page.screenshot({ path: info.outputPath(`invoice-notes-${width}.png`) });
    await page.keyboard.press("Home");
    await expect(tabs.getByRole("tab", { name: "گردش مالی" })).toBeFocused();
    if (width === 1440) {
      const refresh = workspace.getByTestId("finance-refresh");
      const invoiceId = new URL(page.url()).searchParams.get("invoice");
      const count: number[] = [];
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const response = page.waitForResponse(request => request.url().endsWith(`/finance/invoices/${invoiceId}`));
        await refresh.click();
        await response;
        await expect(refresh).toBeEnabled();
        await expect(tabs.getByRole("tab", { name: "یادداشت‌های مالی" })).toHaveCount(1);
        await expect(workspace.getByTestId("invoice-notes")).toHaveCount(1);
        count.push(await workspace.getByTestId("invoice-notes").count());
      }
      await info.attach("invoice-refresh-notes-count", { body: JSON.stringify(count), contentType: "application/json" });
    }
  });
}


test("returning from the full invoice restores list search, page size, scroll and row focus", async ({ page }) => {
  await loginAs(page, receptionistCreds());
  const entry = await seededAppointment("FIN-12");
  const record = await bff(page, "GET", `/api/v1/appointments/${entry.appointment}`);
  const searchName = String(record.body?.patient_last_name);
  expect(searchName).not.toBe("undefined");
  await page.setViewportSize({width: 1280, height: 560});
  await page.goto(entry.list);
  await page.getByTestId("list-limit").selectOption("25");
  const search = page.getByTestId("list-search");
  const filtered = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.endsWith("/appointments/management") && url.searchParams.get("q") === searchName
      && url.searchParams.get("limit") === "25" && response.ok();
  });
  await search.fill(searchName);
  const matching = await (await filtered).json();
  expect(matching.total).toBeGreaterThan(0);
  expect(matching.total).toBeLessThan(25);
  await expect(page.getByTestId("appointment-row")).toHaveCount(matching.total);
  const row = page.getByTestId("appointment-row").and(page.locator(`[data-row-key="${entry.appointment}"]`));
  const opener = row.getByTestId("list-open-finance");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  const scroll = await page.evaluate(() => window.scrollY);
  await page.getByTestId("finance-drawer-full-invoice").click();
  await page.getByRole("link", {name: "بازگشت به نمای قبلی"}).click();
  await expect(search).toHaveValue(searchName);
  await expect(page.getByTestId("list-limit")).toHaveValue("25");
  const reopened = page.getByTestId("appointment-finance-drawer");
  await expect(reopened.getByTestId("finance-drawer-pending")).toHaveText("69,300 تومان");
  await page.screenshot({ path: test.info().outputPath("restored-finance-drawer.png"), animations: "disabled" });
  await reopened.getByRole("button", { name: "بستن", exact: true }).click();
  await expect(opener).toBeFocused();
  await expect.poll(async () => Math.abs((await page.evaluate(() => window.scrollY)) - scroll)).toBeLessThan(2);
});

test("returning from the full invoice restores dashboard filters and selection", async ({ page }) => {
  await loginAs(page, receptionistCreds());
  const entry = await seededAppointment("FIN-12");
  const record = await bff(page, "GET", `/api/v1/appointments/${entry.appointment}`);
  const name = String(record.body?.patient_last_name);
  await page.goto("/dashboard#dash-today");
  await page.getByTestId("filter-toggle").click();
  const schedule = page.getByTestId("today-schedule");
  const size = schedule.getByTestId("dashboard-day-page-size-select").getByRole("button");
  await size.click();
  await page.getByRole("option", { name: "20", exact: true }).click();
  const search = page.getByTestId("dashboard-day-search");
  await search.fill(name);
  const row = page.getByTestId("dashboard-row").and(page.locator(`[data-row-key="${entry.appointment}"]`));
  const opener = row.getByTestId("dashboard-open-finance");
  await expect(schedule.getByTestId("pagination-footer").getByRole("navigation")).toHaveAttribute("aria-busy", "false");
  await opener.click();
  await page.getByTestId("finance-quick-MORE").click();
  await page.getByTestId("finance-drawer-full-invoice").click();
  await page.getByRole("link", { name: "بازگشت به نمای قبلی" }).click();
  await expect(search).toHaveValue(name);
  await expect(size).toHaveText("20");
  await expect(page.getByTestId("filter-toggle")).toHaveAttribute("aria-expanded", "true");
  const reopened = page.getByTestId("appointment-finance-drawer");
  await expect(reopened.getByTestId("finance-drawer-pending")).toHaveText("69,300 تومان");
  await reopened.getByRole("button", { name: "بستن", exact: true }).click();
  await expect(opener).toBeFocused();
});

test("returning from the invoice preserves a dashboard page after the first", async ({ page }) => {
  await loginAs(page, receptionistCreds());
  const entry = await seededAppointment("FIN-12");
  const start = new Date(`${entry.day}T00:00:00+03:30`);
  const end = new Date(start.getTime() + 86_400_000);
  const params = new URLSearchParams({ start_at_utc: start.toISOString(), end_at_utc: end.toISOString(), limit: "50" });
  const result = await bff(page, "GET", `/api/v1/dashboard/day?${params}`);
  expect(result.status).toBe(200);
  const rows = result.body?.items as { appointment_id: string }[];
  const pageNumber = Math.floor(rows.findIndex(item => item.appointment_id === entry.appointment) / 5) + 1;
  expect(pageNumber).toBeGreaterThan(1);

  await page.goto("/dashboard#dash-today");
  const footer = page.getByTestId("pagination-footer");
  await footer.getByTestId("dashboard-day-page-size-select").getByRole("button").click();
  await page.getByRole("option", { name: "5", exact: true }).click();
  const active = footer.locator('button[aria-current="page"]');
  for (let counter = 1; counter < pageNumber; counter++) {
    await expect(active).toHaveText(String(counter));
    await footer.getByTestId("pagination-next").click();
  }
  await expect(active).toHaveText(String(pageNumber));
  const row = page.getByTestId("dashboard-row").and(page.locator(`[data-row-key="${entry.appointment}"]`));
  const opener = row.getByTestId("dashboard-open-finance");
  await opener.click();
  await page.getByTestId("finance-quick-MORE").click();
  await page.getByTestId("finance-drawer-full-invoice").click();
  await page.getByRole("link", { name: "بازگشت به نمای قبلی" }).click();
  await expect(active).toHaveText(String(pageNumber));
  const reopened = page.getByTestId("appointment-finance-drawer");
  await expect(reopened.getByTestId("finance-drawer-pending")).toHaveText("69,300 تومان");
  await reopened.getByRole("button", { name: "بستن", exact: true }).click();
  await expect(opener).toBeFocused();
});

test("dashboard note and patient navigation reopen the same authorized appointment", async ({ page }, info) => {
  await loginAs(page, receptionistCreds());
  const entry = await seededAppointment("OUTCOME-01");
  const noteText = "یادداشت آزمایشی برای بازگشت به نوبت";
  const added = await bff(page, "POST", `/api/v1/appointments/${entry.appointment}/operational-notes`, {
    headers: { "Idempotency-Key": "dashboard-return-note-" + entry.appointment },
    body: { body: noteText, show_in_report: true },
  });
  expect(added.status).toBe(200);
  await page.goto("/dashboard#dash-today");
  const row = page.getByTestId("dashboard-row").and(page.locator(`[data-row-key="${entry.appointment}"]`));
  const marker = row.getByTestId("appointment-note-marker");
  await marker.hover();
  await expect(page.getByTestId("appointment-note-tooltip")).toBeVisible();
  await page.screenshot({ path: info.outputPath("dashboard-note-marker.png"), animations: "disabled" });
  await marker.click();
  const drawer = page.getByTestId("appointment-dialog");
  await expect(drawer.getByTestId("appointment-notes-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(drawer.getByTestId("appointment-note-list")).toContainText(noteText);
  await drawer.getByTestId("appointment-note-history-link").click();
  await expect(page.getByTestId("appointment-notes-workspace")).toBeVisible();
  await page.getByRole("link", { name: "بازگشت به نمای قبلی" }).click();
  await expect(drawer.getByTestId("appointment-note-list")).toContainText(noteText);
  await page.screenshot({ path: info.outputPath("dashboard-restored-appointment-notes.png"), animations: "disabled" });
  await drawer.getByTestId("appointment-patient-link").click();
  await expect(page.getByTestId("patient-profile-page")).toBeVisible();
  await page.getByRole("link", { name: "بازگشت به نمای قبلی" }).click();
  await expect(drawer.getByTestId("appointment-note-list")).toContainText(noteText);
  await drawer.getByTestId("appointment-patient-link").click();
  await expect(page.getByTestId("patient-profile-page")).toBeVisible();
  await page.getByTestId("patient-finance-workspace").click();
  await expect(page.getByTestId("finance-patient-filter")).toBeVisible();
  const multiHop = page.getByRole("link", {name:"بازگشت به نمای قبلی"});
  await expect(multiHop).toBeVisible();
  await page.screenshot({path:info.outputPath("patient-finance-return-origin.png"),animations:"disabled"});
  await page.goBack();
  await expect(page.getByTestId("patient-profile-page")).toBeVisible();
  await page.goBack();
  await expect(drawer.getByTestId("appointment-note-list")).toContainText(noteText);
  await drawer.getByTestId("appointment-patient-link").click();
  await page.getByTestId("patient-finance-workspace").click();
  await page.getByRole("link",{name:"بازگشت به نمای قبلی"}).click();
  await expect(drawer.getByTestId("appointment-note-list")).toContainText(noteText);
});

test("an expired return offers the ordinary profile and cannot reopen a stale appointment drawer", async ({page})=>{
  await loginAs(page,receptionistCreds());
  const entry=await seededAppointment("OUTCOME-01");
  await page.goto(entry.list);
  const row=page.getByTestId("appointment-row").and(page.locator(`[data-row-key="${entry.appointment}"]`));
  await row.getByTestId("appointment-open").click();
  const drawer=page.getByTestId("appointment-dialog");
  await drawer.getByTestId("appointment-patient-link").click();
  await expect(page.getByRole("link",{name:"بازگشت به نمای قبلی"})).toBeVisible();
  await page.clock.setFixedTime(new Date(Date.now()+16*60_000));
  await page.goBack();
  await expect(row).toBeVisible();
  await expect(drawer).toHaveCount(0);
  await page.goForward();
  await expect(page.getByTestId("patient-profile-page")).toBeVisible();
  await expect(page.getByRole("link",{name:"بازگشت به نمای قبلی"})).toHaveCount(0);
});

test("a missing appointment is fetched again on return and direct URLs cannot provide a return target", async ({ page }) => {
  await loginAs(page, receptionistCreds());
  const { list, appointment } = await seededAppointment("OUTCOME-01");
  await page.goto(list);
  await page.getByTestId("appointment-row").and(page.locator(`[data-row-key="${appointment}"]`))
    .getByTestId("appointment-open").click();
  const drawer = page.getByTestId("appointment-dialog");
  await drawer.getByTestId("appointment-patient-link").click();
  await expect(page.getByTestId("patient-profile-page")).toBeVisible();
  const profile = new URL(page.url()).pathname;
  const back = page.getByRole("link", { name: "بازگشت به نمای قبلی" });
  await expect(back).toHaveAttribute("href", list);
  await page.route(`**/api/v1/appointments/${appointment}`, route => route.fulfill({
    status: 404, json: { error: "appointment_not_found" },
  }));
  const retry = page.waitForResponse(response => response.url().endsWith(`/api/v1/appointments/${appointment}`));
  await back.click();
  expect((await retry).status()).toBe(404);
  await expect(drawer).toHaveCount(0);
  await expect(page).toHaveURL(url => url.pathname + url.search === list);

  await page.goto(`${profile}?return_to=${encodeURIComponent("https://invalid.example/appointments")}`);
  await expect(page.getByTestId("patient-profile-page")).toBeVisible();
  await expect(back).toHaveCount(0);
});

test("return context cannot cross accounts after sign-out and a new sign-in", async ({ page }) => {
  await loginAs(page, receptionistCreds());
  const { list, appointment } = await seededAppointment("OUTCOME-01");
  await page.goto(list);
  await page.getByTestId("appointment-row").and(page.locator(`[data-row-key="${appointment}"]`))
    .getByTestId("appointment-open").click();
  const drawer = page.getByTestId("appointment-dialog");
  await drawer.getByTestId("appointment-patient-link").click();
  const back = page.getByRole("link", { name: "بازگشت به نمای قبلی" });
  await expect(back).toBeVisible();
  const profile = new URL(page.url()).pathname;
  await page.getByTestId("logout-button").click();
  await expect(page).toHaveURL(/\/login/);
  await loginAs(page, credsFromEnv("OWNER"));
  await page.goto(profile);
  await expect(page.getByTestId("patient-profile-page")).toBeVisible();
  await expect(back).toHaveCount(0);
  await page.goto(list);
  await expect(page.getByTestId("appointments-page")).toBeVisible();
  await expect(drawer).toHaveCount(0);
});

test("a return rechecks appointment access after the receptionist loses the detail grant", async ({ page, browser }) => {
  const receptionist = receptionistCreds();
  await loginAs(page, receptionist);
  const { list, appointment } = await seededAppointment("OUTCOME-01");
  await page.goto(list);
  await page.getByTestId("appointment-row").and(page.locator(`[data-row-key="${appointment}"]`))
    .getByTestId("appointment-open").click();
  const drawer = page.getByTestId("appointment-dialog");
  await drawer.getByTestId("appointment-patient-link").click();
  const back = page.getByRole("link", { name: "بازگشت به نمای قبلی" });
  await expect(back).toBeVisible();

  const owner = await browser.newPage();
  try {
    await loginAs(owner, credsFromEnv("OWNER"));
    const accounts = await bff(owner, "GET", `/api/v1/access/accounts?q=${encodeURIComponent(receptionist.login)}`);
    expect(accounts.status).toBe(200);
    const account = (accounts.body?.items as { login_identifier: string; account_id: string; roles: string[] }[])
      .find(item => item.login_identifier === receptionist.login)!;
    expect(account).toBeTruthy();
    const roles = await bff(owner, "GET", "/api/v1/access/roles");
    const original = (roles.body?.items as { role_code: string; role_id: string }[])
      .filter(item => account.roles.includes(item.role_code)).map(item => item.role_id);
    expect(original).toHaveLength(account.roles.length);
    expect(original.length).toBeGreaterThan(0);
    const grant = "BETA01B_APPOINTMENTS_LIST";
    const minimal = await bff(owner, "POST", "/api/v1/access/roles", { body: {
      role_code: "H06_LIST_ONLY", role_name: "فهرست نوبت بدون جزئیات", permissions: [grant],
    } });
    expect(minimal.status).toBe(201);
    const scopes = `/api/v1/access/roles/${minimal.body?.role_id}/permission-scopes`;
    const definitions = await bff(owner, "GET", scopes);
    const revision = (definitions.body?.permissions as { revision: string }[])[0].revision;
    const scoped = await bff(owner, "PUT", `${scopes}/${grant}`, {
      body: { expected_revision: revision, scopes: [{ scope_mode: "ALL" }] },
    });
    expect(scoped.status).toBe(200);
    const assignment = `/api/v1/access/accounts/${account.account_id}/roles`;
    try {
      const revoked = await bff(owner, "PUT", assignment, { body: { role_ids: [minimal.body?.role_id] } });
      expect(revoked.status).toBe(200);
      expect((await bff(page, "GET", `/api/v1/appointments/${appointment}`)).status).toBe(403);
      await back.click();
      await expect(page.getByTestId("appointments-page")).toBeVisible();
      await expect(drawer).toHaveCount(0);
    } finally {
      const restored = await bff(owner, "PUT", assignment, { body: { role_ids: original } });
      expect(restored.status).toBe(200);
    }
  } finally {
    await owner.close();
  }
});

test("a correction invoice returns to its original appointment with Back and an explicit link", async ({ page }, info) => {
  await loginAs(page, credsFromEnv("OWNER"));
  const { list: origin, appointment } = await seededAppointment("COR-01");
  const source = await bff(page, "GET", `/api/v1/appointments/${appointment}`);
  expect(source.status).toBe(200);
  const patientName = `${source.body?.patient_first_name} ${source.body?.patient_last_name}`;
  const row = page.getByTestId("appointment-row").and(page.locator(`[data-row-key="${appointment}"]`));
  const drawer = page.getByTestId("appointment-dialog");
  const correction = page.getByTestId("exceptional-correction-page");
  await page.goto(origin);
  await row.getByTestId("appointment-open").click();

  async function openCorrectionInvoice() {
    const entry = drawer.getByTestId("appointment-correct-status");
    await entry.click();
    if (await page.getByTestId("appointment-correct-panel").isVisible()) {
      await page.getByTestId("review-recorded-performance").click();
    }
    await expect(correction).toBeVisible();
    await correction.getByRole("button", {name:"نتیجه بررسی انجام خدمت"}).click();
    await page.getByRole("option", {name:"خدمت واقعاً انجام شده",exact:true}).click();
    const link = correction.getByRole("link", { name: "مشاهده صورتحساب مرتبط" });
    const invoice = await link.getAttribute("href");
    expect(invoice).toMatch(/\/finance\?invoice=[a-f0-9-]{36}/);
    await link.click();
    await expect(page).toHaveURL(url => url.pathname + url.search === invoice);
    await page.getByTestId("tab-invoice-accounting").click();
    await expect(page.getByTestId("finance-invoice-accounting")).toBeVisible();
  }

  await openCorrectionInvoice();
  const back = page.getByRole("link", { name: "بازگشت به نمای قبلی" });
  await expect(back).toHaveAttribute("href", origin);
  await page.goBack();
  await expect(correction).toBeVisible();
  await page.goBack();
  await expect(drawer).toContainText(patientName);
  await openCorrectionInvoice();
  await back.click();
  await expect(drawer).toContainText(patientName);
  await page.screenshot({path: info.outputPath("exceptional-finance-workspace-return.png")});
  await drawer.getByRole("button",{name:"بستن",exact:true}).click();
  await expect(row.getByTestId("appointment-open")).toBeFocused();
});
