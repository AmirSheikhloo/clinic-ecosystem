import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { tehranTodayYmd, tehranYmdOf } from "../lib/tehran";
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
  await expect(page.getByTestId("pagination-summary")).toHaveText("نمایش 1 تا 25 از 50");
  await page.getByTestId("pagination-next").click();
  await expect(page.getByTestId("pagination-summary")).toHaveText("نمایش 26 تا 50 از 50");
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
  await report.getByRole("button", {name: "خدمت", exact: true}).click();
  await page.getByRole("option", {name: "تمرین‌درمانی", exact: true}).click();
  await expect(report.getByRole("cell", { name: "تمرین‌درمانی", exact: true })).toHaveCount(2);
  await expect(report.getByRole("row",{name:/شادی کاشانی.*تمرین‌درمانی/}).getByRole("cell").last()).toHaveText("257,500");
  const fixed = report.getByRole("row",{name:/امین واعظی.*تمرین‌درمانی/});
  await expect(fixed.getByRole("cell",{name:"212,500",exact:true})).toHaveCount(2);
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

test("the dashboard distinguishes real invoices and records their actual badge distribution", async ({ page },info) => {
  await loginAs(page, receptionistCreds());
  const file = path.join(process.env.BETA01B_ARTIFACT_DIR ?? "", "demo_dataset_manifest.json");
  const manifest: {counts:{ops:{finance_fixture_days:Record<string,{appointments:number;posted_invoices:number}>}}} =
    JSON.parse(await readFile(file, "utf8"));
  const today = tehranTodayYmd();
  const days = manifest.counts.ops.finance_fixture_days;
  const range = (day:string) => {
    const start = new Date(`${day}T00:00:00+03:30`);
    const end = new Date(start.getTime()+86_400_000);
    return new URLSearchParams({start_at_utc:start.toISOString(),end_at_utc:end.toISOString(),limit:"100"});
  };
  type StatusRow = {appointment_id:string; financial_status_code?:string;finance_review_reason?:string};
  const distributions = [];
  for (const day of Object.keys(days)) {
    const endpoint = day===today ? "dashboard/day" : "appointments/management";
    const result = await bff(page,"GET",`/api/v1/${endpoint}?${range(day)}`);
    expect(result.status,JSON.stringify(result.body)).toBe(200);
    const rows = result.body?.items as StatusRow[];
    expect(rows).toHaveLength(days[day].appointments);
    const statuses:Record<string,number> = {}, reasons:Record<string,number> = {};
    for (const row of rows) {
      const status = row.financial_status_code ?? "NO_VISIBLE_BADGE";
      statuses[status] = (statuses[status]??0)+1;
      if (status==="UNKNOWN" || status==="NO_VISIBLE_BADGE" || status==="FINANCE_REVIEW") {
        const label = row.finance_review_reason ?? "NO_REVIEW_REASON";
        reasons[label] = (reasons[label]??0)+1;
      }
    }
    distributions.push({day,endpoint,...days[day],without_posted_invoice:rows.length-days[day].posted_invoices,statuses,reasons});
  }
  const snapshot = distributions.find(day=>day.day===today)!;
  const postedStatuses = ["UNPAID","PARTIAL","PAID","REFUND_PENDING","PARTIAL_REFUND","FULL_REFUND","ZERO_PAYABLE"];
  expect(postedStatuses.reduce((total, status) => total + (snapshot.statuses[status] ?? 0), 0)).toBe(snapshot.posted_invoices);
  for (const status of ["UNPAID","PARTIAL","PAID","REFUND_PENDING","FULL_REFUND","ZERO_PAYABLE"]) {
    expect(snapshot.statuses[status]??0,status).toBeGreaterThan(0);
  }
  const unresolved = [];
  for (const id of ["FIN-UNKNOWN","FIN-FUTURE-DRAFT"]) {
    const params = new URL(await caseTarget(id),"http://localhost").searchParams;
    const day = params.get("date")!;
    const result = await bff(page,"GET",`/api/v1/appointments/management?${range(day)}`);
    expect(result.status).toBe(200);
    const row = (result.body?.items as StatusRow[]).find(item=>item.appointment_id===params.get("open"));
    expect(row).toBeTruthy();
    unresolved.push({id,day,status:row?.financial_status_code??"NO_VISIBLE_BADGE",reason:row?.finance_review_reason??null});
  }
  expect(unresolved.map(row => row.status)).toEqual(["FINANCE_REVIEW", "NO_INVOICE"]);
  await writeFile(info.outputPath("visible-financial-badge-distribution.json"),JSON.stringify({distributions,unresolved},null,2));
  await page.goto("/dashboard");
  const schedule = page.getByTestId("today-schedule");
  await schedule.getByTestId("dashboard-day-page-size-select").getByRole("button").click();
  await page.getByRole("option", {name: "50", exact: true}).click();
  const status = schedule.getByTestId("finance-status-cell");
  await expect(status.locator('[data-finance-tone="paid"]')).toHaveCount(snapshot.statuses.PAID);
  await expect(status.locator('[data-finance-tone="partial"]')).toHaveCount(snapshot.statuses.PARTIAL);
  await expect(status.locator('[data-finance-tone="unpaid"]')).toHaveCount(snapshot.statuses.UNPAID);
  for (const width of [1280, 1024, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const clipped = await schedule.getByTestId("dashboard-row").evaluateAll(rows => rows.flatMap(row => {
      const badges = row.querySelectorAll(".ds-finance-status-label, .ds-ops-badge");
      return Array.from(badges).flatMap(badge => {
        const cell = badge.closest("td")!.getBoundingClientRect();
        const bounds = badge.getBoundingClientRect();
        return bounds.left < cell.left + 2 || bounds.right > cell.right - 2 ? [badge.textContent] : [];
      });
    }));
    expect(clipped, `statuses fit their columns at ${width}px`).toEqual([]);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.screenshot({path: info.outputPath("acceptance-dashboard-finance.png")});
});

async function caseTarget(id: string) {
  const file = path.join(process.env.BETA01B_ARTIFACT_DIR ?? "", "demo_dataset_manifest.json");
  const manifest: {acceptance_cases: {id: string; target: string}[]} = JSON.parse(await readFile(file, "utf8"));
  const entry = manifest.acceptance_cases.find(item => item.id === id);
  if (!entry?.target) throw new Error(`Missing acceptance case target ${id}`);
  return entry.target;
}

test("the Persian guide leads to a real shared draft and freezes the two contractual shares", async ({ page }, info) => {
  await loginAs(page, login("owner"));
  await page.goto(await caseTarget("FIN-SHARED-EXERCISE"));
  await page.getByTestId("appointment-open-finance").click();
  await page.getByTestId("finance-drawer-create-draft").click();
  await page.getByRole("link", { name: "مشاهدهٔ صورتحساب کامل" }).click();
  await page.getByTestId("tab-invoice-accounting").click();
  const basis = page.getByTestId("shared-share-basis");
  await basis.getByText("مبنای سهم خدمت مشترک", { exact: true }).click();
  await basis.getByLabel(/شادی کاشانی.*وزن مبنا/).fill("3");
  await basis.getByLabel(/امین واعظی.*وزن مبنا/).fill("2");
  await basis.getByLabel("دلیل تعیین سهم مشترک").fill("تقسیم زمان اجرای تمرین بین دو درمانگر");
  await basis.getByRole("button", { name: "پیش‌نمایش سهم مشترک" }).click();
  const distribution = basis.getByTestId("shared-basis-distribution");
  await expect(distribution.getByRole("listitem").filter({ hasText: "شادی کاشانی" })).toContainText("24,000 · سهم 6,000");
  await expect(distribution.getByRole("listitem").filter({ hasText: "امین واعظی" })).toContainText("16,000 · سهم 8,500");
  await basis.getByRole("button", { name: "تثبیت مبنای سهم" }).click();
  await expect(basis.getByRole("button", { name: "پیش‌نمایش سهم مشترک" })).toHaveCount(0);
  await expect(distribution.getByRole("listitem")).toHaveCount(2);
  const invoiceId = new URL(page.url()).searchParams.get("invoice");
  expect(invoiceId).toBeTruthy();
  const invoice = await bff(page, "GET", `/api/v1/finance/invoices/${invoiceId}`);
  expect(invoice.status).toBe(200);
  expect(invoice.body?.allocations).toEqual([]);
  await basis.screenshot({ path: info.outputPath("acceptance-frozen-shared-basis.png") });
});

test("the Persian archival fixture resumes a pending correction without moving cash", async ({ page }, info) => {
  await loginAs(page, login("owner"));
  const target = await caseTarget("COR-LEGACY-SHARE");
  const appointment = target.split("/").at(-1);
  const options = new URLSearchParams({ assessment: "ERRONEOUS", target_status: "CANCELLED" });
  const plan = await bff(page, "GET", `/api/v1/appointments/${appointment}/exceptional-review?${options}`);
  expect(plan.status).toBe(200);
  const facts = plan.body?.facts as { finance: { invoice_id: string }[] };
  const invoice = `/api/v1/finance/invoices/${facts.finance[0].invoice_id}`;
  await page.goto(target);
  const correction = page.getByTestId("exceptional-correction-page");
  await correction.getByRole("button", { name: "نتیجه بررسی انجام خدمت" }).click();
  await page.getByRole("option", { name: "انجام خدمت به اشتباه ثبت شده" }).click();
  await page.getByRole("button", { name: "وضعیت عملیاتی پس از رسیدگی" }).click();
  await page.getByRole("option", { name: "لغوشده", exact: true }).click();
  await expect(page.getByTestId("exceptional-plan-facts")).toBeVisible();
  await expect(correction.getByText("بازبینی سند سهم تاریخی")).toBeVisible();
  await expect(correction.getByText(/ماندهٔ ثبت‌شده 9,000 تومان/)).toBeVisible();
  await correction.getByLabel("دلیل مستند").fill("اصلاح ثبت اشتباه انجام پس از بازبینی آزمایشی");
  await correction.getByLabel("مرجع مدرک", { exact: true }).fill("برگهٔ آزمایشی بازبینی انجام");
  await correction.getByRole("checkbox", { name: /تأیید می‌کنم هزینه/ }).check();
  const submit = correction.getByRole("button", { name: "ثبت نتیجه طرح اصلاح" });
  await submit.click();
  await expect(correction.getByText(/پرونده رسیدگی ذخیره شد/)).toBeVisible();
  expect((await bff(page, "GET", invoice)).body).toMatchObject({ outstanding: 500_000, refunds: [], allocations: [] });
  await page.screenshot({ path: info.outputPath("acceptance-historical-share-awaiting-evidence.png") });

  await correction.getByRole("button", { name: /ادامه رسیدگی/ }).click();
  await correction.getByLabel("مرجع بایگانی سند سهم").fill("بایگانی آزمایشی سهم 08");
  await correction.getByLabel("فایل سند اصلی سهم").setInputFiles(
    path.join(process.env.BETA01B_ARTIFACT_DIR ?? "", "HISTORICAL-SHARE-FA.txt"),
  );
  await correction.getByRole("checkbox", { name: /سهم شناسایی‌شده را با سند اصلی تطبیق دادم/ }).check();
  await page.screenshot({ path: info.outputPath("acceptance-historical-share-document.png") });
  await submit.click();
  await expect(correction.getByText(/نتیجه بررسی ثبت شد/)).toBeVisible();
  expect((await bff(page, "GET", invoice)).body).toMatchObject({ outstanding: 0, refunds: [], allocations: [],
    adjustments: [expect.objectContaining({ patient_delta_irr: -500_000 })] });
  expect((await bff(page, "GET", `/api/v1/appointments/${appointment}`)).body?.status).toBe("CANCELLED");
  await page.screenshot({ path: info.outputPath("acceptance-historical-share-applied.png") });
});

test("the compact guide's free service records a clinic-funded obligation with no patient cash", async ({ page }, info) => {
  await loginAs(page, login("owner"));
  const target = await caseTarget("FIN-FUND-CREATE");
  expect(await caseTarget("FIN-FUND-OVERRIDE")).toBe(target);
  await page.goto(target);
  await page.getByTestId("appointment-open-finance").click();
  const drawer = page.getByTestId("appointment-finance-drawer");
  await drawer.getByTestId("finance-drawer-create-draft").click();
  const fullInvoice = drawer.getByTestId("finance-drawer-full-invoice");
  await expect(fullInvoice).toBeVisible();
  const href = (await fullInvoice.getAttribute("href"))!;
  const invoice = new URL(href, "http://localhost").searchParams.get("invoice");
  await drawer.getByTestId("finance-drawer-discount").click();
  const policy = drawer.getByTestId("finance-drawer-share-policy");
  await policy.getByText("سیاست تخفیف برای سهم همین خدمت").click();
  await policy.getByRole("button", { name: "درمانگر", exact: true }).click();
  await page.getByRole("listbox", { name: "درمانگر", exact: true }).getByRole("option", { name: "امین واعظی" }).click();
  await drawer.getByTestId("finance-drawer-discount-percent").fill("100");
  const pick = policy.getByRole("button", { name: "سیاست تخفیف", exact: true });
  await pick.click();
  await page.getByRole("option", { name: /تخفیف در محاسبه سهم درمانگر/ }).click();
  await expect(policy.getByLabel("مرجع درخواست یا رضایت درمانگر")).toBeVisible();
  await expect(policy.getByTestId("finance-drawer-share-preview")).toContainText("سهم قراردادی 0 تومان");
  await pick.click();
  await page.getByRole("option", { name: "تخفیف بر عهده کلینیک", exact: true }).click();
  await policy.getByLabel("دلیل ثبت سیاست").fill("تعهد آزمایشی کلینیک برای ادامهٔ تمرین‌درمانی");
  await drawer.getByTestId("finance-drawer-reason").getByRole("button").click();
  await page.getByRole("option", { name: "تخفیف حمایتی یا مناسبتی" }).click();
  await expect(policy.getByTestId("finance-drawer-share-preview")).toContainText("8,500 تومان");
  await drawer.getByTestId("finance-drawer-submit").click();
  await expect(drawer.getByTestId("toast-item").getByText("تخفیف ثبت شد")).toBeVisible();
  await drawer.getByTestId("finance-drawer-post").click();
  await expect.poll(async () => (await bff(page, "GET", `/api/v1/finance/invoices/${invoice}`)).body?.status)
    .toBe("POSTED");
  await drawer.getByRole("button", { name: "بستن", exact: true }).click();
  const id = new URL(target, "http://localhost").searchParams.get("open");
  if (!(await page.getByTestId("appointment-dialog").isVisible())) {
    await page.getByTestId("appointment-row").and(page.locator(`[data-row-key="${id}"]`))
      .getByTestId("appointment-open").click();
  }
  await page.getByTestId("appointment-complete").click({ timeout: 10_000 });
  await expect.poll(async () => (await bff(page, "GET", `/api/v1/appointments/${id}`)).body?.status)
    .toBe("COMPLETED");
  await page.goto(href);
  await page.getByTestId("tab-invoice-accounting").click();
  await expect(page.getByTestId("invoice-share-funding")).toContainText("ماندهٔ تعهد 8,500 تومان");
  expect((await bff(page, "GET", `/api/v1/finance/invoices/${invoice}`)).body)
    .toMatchObject({ outstanding: 0, received_attributed_total: 0, refunds: [], allocations: [] });
  await page.screenshot({ path: info.outputPath("acceptance-clinic-funded-no-cash.png") });
});

test("a second therapist reads the course team's seeded note from their own appointment", async ({ page }) => {
  await loginAs(page, login("clinician.peer"));
  const noteTarget = await caseTarget("NOTE-PEER");
  await page.goto(noteTarget);
  await page.getByTestId("clinical-encounter-toggle").click();
  await expect(page.getByTestId("clinical-notes")).toContainText("ادامه تمرین‌های خانگی");
  await page.screenshot({path: test.info().outputPath("acceptance-shared-course.png")});
});

test("the Persian guide opens the seeded reception note and returns to its appointment", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 940 });
  await loginAs(page, receptionistCreds());
  await page.goto(await caseTarget("NOTE-OPS"));
  await page.getByTestId("appointment-notes-toggle").click();
  await expect(page.getByTestId("appointment-drawer-note-marker")).toBeVisible();
  const note = "پیش از مراجعه برای تأیید ساعت تماس بگیرید.";
  await expect(page.getByTestId("appointment-note-list")).toContainText(note);
  const history = page.getByTestId("appointment-note-history-link");
  await history.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("appointment-drawer-active-note.png") });
  await history.click();
  await expect(page.getByTestId("appointment-notes-workspace")).toContainText("تمرین‌درمانی");
  await expect(page.getByTestId("appointment-note-list")).toContainText(note);
  await page.screenshot({ path: info.outputPath("round3-appointment-operational-note.png") });
  await page.getByRole("link", { name: "بازگشت به نمای قبلی" }).click();
  await expect(page.getByTestId("appointment-drawer-note-marker")).toBeVisible();
});

test("the note workspace paginates 31 notes and searches beyond the first page", async ({ page }, info) => {
  await loginAs(page, receptionistCreds());
  await page.goto(await caseTarget("NOTE-HIGH"));
  await page.getByTestId("appointment-notes-toggle").click();
  const recent = page.getByTestId("appointment-note-row");
  await expect(recent).toHaveCount(5);
  await expect(recent.getByText("کد رهگیری تماس اولیه", { exact: false })).toHaveCount(0);
  await page.getByTestId("appointment-note-history-link").click();
  await expect(recent).toHaveCount(25);
  await page.getByRole("button", { name: "صفحهٔ بعد" }).click();
  await expect(recent).toHaveCount(6);
  await expect(recent.getByText("کد رهگیری تماس اولیه", { exact: false })).toBeVisible();
  await page.screenshot({ path: info.outputPath("appointment-note-history-page-two.png"), animations: "disabled" });
  await page.getByRole("button", { name: "صفحهٔ قبل" }).click();
  await page.getByRole("button", { name: "جست‌وجوی یادداشت‌ها" }).click();
  await page.getByRole("searchbox", { name: "جست‌وجوی متن یادداشت" }).fill("کد رهگیری تماس اولیه");
  await page.getByRole("button", { name: "جست‌وجو", exact: true }).click();
  await expect(recent).toHaveCount(1);
  await expect(recent).toContainText("کد رهگیری تماس اولیه");
  await recent.getByRole("button", { name: "عملیات یادداشت" }).click();
  await expect(page.getByRole("menuitem", { name: "ویرایش یادداشت" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("appointment-note-menu-fa.png"), animations: "disabled" });
  await page.getByTestId("appointment-note-edit").click();
  await page.getByTestId("appointment-note-edit-body").fill("کد رهگیری تماس اولیه با برگهٔ بایگانی تطبیق داده شد.");
  await page.getByTestId("appointment-note-edit-reason").fill("تطبیق با برگهٔ الکترونیکی");
  await page.screenshot({ path: info.outputPath("appointment-note-edit-fa.png"), animations: "disabled" });
  await page.getByRole("button", { name: "ثبت نسخهٔ جدید" }).click();
  await expect(recent).toContainText("ویرایش‌شده");
  await recent.getByRole("button", { name: "نسخه‌های یادداشت" }).click();
  await expect(recent.getByText("نسخهٔ اصلی", { exact: false })).toBeVisible();
});

test("the guide's scheduled appointment offers outcomes without independent attendance", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 940 });
  await loginAs(page, receptionistCreds());
  const target = new URL(await caseTarget("OUTCOME-01"), "http://localhost");
  const appointment = target.searchParams.get("open");
  await page.goto("/dashboard");
  const row = page.getByTestId("dashboard-row").and(page.locator(`[data-row-key="${appointment}"]`));
  await row.getByTestId("ops-status-trigger").click();
  const menu = page.getByTestId("ops-status-panel");
  await expect(menu.getByTestId("ops-action-not-performed")).toBeVisible();
  await expect(menu.getByTestId("ops-action-cancel")).toBeVisible();
  await expect(menu.getByTestId("ops-action-check-in")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("appointment-direct-outcome.png") });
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

test.describe("dashboard channel and pagination controls", () => {
  test.use({ hasTouch: true });

  test("centers desktop pagination and provides authorized booking channel explanations", async ({ page }, info) => {
    await loginAs(page, receptionistCreds());
    await page.setViewportSize({ width: 1440, height: 950 });
    await page.goto("/dashboard");
    const footer = page.getByTestId("pagination-footer");
    const size = footer.getByTestId("dashboard-day-page-size-select").getByRole("button");
    await size.click();
    await page.getByRole("option", { name: "50", exact: true }).click();
    await expect(footer.getByTestId("pagination-range")).toHaveText("نمایش 1 تا 50 از 50");
    const nav = footer.getByRole("navigation", { name: "صفحه‌بندی" });
    const [group, boundary, select] = await Promise.all([nav.boundingBox(), footer.boundingBox(), size.boundingBox()]);
    expect(Math.abs(group!.x + group!.width / 2 - boundary!.x - boundary!.width / 2)).toBeLessThan(2);
    expect(Math.abs((await nav.getByRole("button", { name: "صفحه 1", exact: true }).boundingBox())!.height - select!.height)).toBeLessThan(1);
    await footer.screenshot({ path: info.outputPath("pagination-desktop.png") });

    const web = page.getByTestId("channel-web").first();
    const bot = page.getByTestId("channel-bot").first();
    const tip = page.getByTestId("booking-channel-tooltip");
    await web.hover();
    await expect(tip).toHaveText("نوبت از طریق سایت گرفته شده است.");
    await expect(tip).toHaveCSS("background-color", "rgb(239, 246, 255)");
    await page.screenshot({ path: info.outputPath("booking-website-tooltip.png") });
    await page.keyboard.press("Escape");
    await expect(tip).toBeHidden();
    await bot.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(bot).toBeFocused();
    await expect(tip).toHaveText("نوبت از طریق ربات گرفته شده است.");
    await page.keyboard.press("Escape");
    await bot.tap();
    await expect(tip).toHaveText("نوبت از طریق ربات گرفته شده است.");
    await page.screenshot({ path: info.outputPath("booking-channel-tooltip.png") });
    await page.keyboard.press("Escape");

    await page.setViewportSize({ width: 390, height: 800 });
    await expect(footer.getByTestId("pagination-range")).toBeVisible();
    await expect(nav.getByRole("button", { name: "صفحه اول" })).toBeDisabled();
    expect(await footer.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await footer.screenshot({ path: info.outputPath("pagination-mobile.png") });
  });
});

test("management cards remain aligned and the department table reports the authorized outcomes", async ({ page }, info) => {
  await loginAs(page, { login: "owner", password: receptionistCreds().password });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto("/dashboard");
  const finance = page.getByTestId("dashboard-financial-today");
  const cashierCard = page.getByTestId("dashboard-cashier-shifts");
  await expect(finance.getByTestId("dashboard-outstanding")).toBeVisible();
  await expect(cashierCard.getByTestId("dashboard-unresolved-shift-discrepancies")).toBeVisible();
  const panel = page.getByRole("region", {name:"خلاصه عملیات امروز"});
  const cards = await panel.locator(".ds-operation-card").evaluateAll(nodes => nodes.map(node => {
    const r = node.getBoundingClientRect();
    return { top: r.top, height: r.height };
  }));
  expect(cards.length).toBeGreaterThanOrEqual(4);
  for (const card of cards) {
    const siblings = cards.filter(item => Math.abs(item.top - card.top) < 1);
    expect(siblings.every(item => Math.abs(item.height - card.height) < 1)).toBe(true);
  }
  await finance.getByRole("button", {name:"جزئیات"}).click();
  await expect(finance.getByText("بازپرداخت امروز")).toBeVisible();
  await finance.getByRole("button", {name:"جزئیات"}).click();
  await panel.locator(".ds-operation-grid").screenshot({path:info.outputPath("management-cards.png")});

  const table = page.getByRole("table", {name:"وضعیت امروز بخش‌ها"});
  for (const heading of ["باز", "انجام‌شده", "لغوشده", "انجام‌نشده", "نسبت انجام نوبت"]) {
    await expect(table.getByRole("columnheader", {name:heading, exact:true})).toBeVisible();
  }
  await expect(table.getByRole("rowheader")).toHaveCount(5);
  await table.screenshot({path:info.outputPath("department-activity.png")});
});

test("a seeded commercial package shows its performed unit, installment and exact balance", async ({page},info)=>{
  await loginAs(page,login("owner"));
  await page.goto(await caseTarget("FIN-PACKAGE-UNIT"));
  const ledger=page.getByTestId("treatment-package-ledger");
  await expect(ledger).toContainText("بسته دو جلسه‌ای مراقبت");
  await expect(ledger.getByText("وجه تخصیص‌یافته",{exact:true}).locator("..")).toContainText("20,000");
  await expect(ledger.getByText("مانده بدهی",{exact:true}).locator("..")).toContainText("30,000");
  await ledger.getByText("جلسه‌های بسته (2)",{exact:true}).click();
  await expect(ledger.getByText("مصرف‌نشده",{exact:false})).toHaveCount(1);
  await ledger.screenshot({path:info.outputPath("persian-package-with-real-installment.png")});
  const target = await caseTarget("COR-PACKAGE-UNIT");
  const appointment = target.split("/").at(-1);
  const correction = await bff(page,"GET",`/api/v1/appointments/${appointment}/exceptional-review`);
  expect(correction.status).toBe(200);
  const finance=(correction.body?.facts as {finance:{line_kind:string}[]}).finance;
  expect(finance.map(item=>item.line_kind)).toEqual(["PACKAGE"]);
  const source = correction.body?.appointment as {scheduled_start_at_utc:string};
  const start=new Date(source.scheduled_start_at_utc);
  const query=new URLSearchParams({start_at_utc:new Date(start.getTime()-1000).toISOString(),
    end_at_utc:new Date(start.getTime()+1000).toISOString(),limit:"100",financial_status:"PACKAGE_COVERED"});
  const list=await bff(page,"GET",`/api/v1/dashboard/day?${query}`);
  expect(list.status).toBe(200);
  expect(list.body?.items).toEqual(expect.arrayContaining([
    expect.objectContaining({appointment_id:appointment,financial_status_code:"PACKAGE_COVERED"}),
  ]));

  const day=tehranYmdOf(source.scheduled_start_at_utc);
  await page.goto(`/appointments?view=day&date=${day}`);
  const opener=page.getByTestId("appointment-row").and(page.locator(`[data-row-key="${appointment}"]`))
    .getByTestId("appointment-open");
  await opener.click();
  const drawer=page.getByTestId("appointment-dialog");
  async function openPackage(){
    await drawer.getByRole("link",{name:"بسته دو جلسه‌ای مراقبت"}).click();
    await expect(ledger).toContainText("بسته دو جلسه‌ای مراقبت");
  }
  await openPackage();
  await page.getByRole("link",{name:"بازگشت به نمای قبلی"}).click();
  await expect(page).toHaveURL(new RegExp(`view=day&date=${day}`));
  await expect(drawer).toBeVisible();
  await openPackage();
  await page.goBack();
  await expect(drawer).toBeVisible();
  await drawer.getByRole("button",{name:"بستن",exact:true}).click();
  await expect(opener).toBeFocused();
});
