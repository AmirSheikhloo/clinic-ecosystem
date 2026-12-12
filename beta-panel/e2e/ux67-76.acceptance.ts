import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { bff, credsFromEnv, loginAs, receptionistCreds } from "./ops-helpers";
import { formatTehran } from "../lib/client";
import { tehranDayBoundsUtc, tehranTodayYmd } from "../lib/tehran";

type Row = {
  appointment_id: string;
  patient_profile_id: string;
  status: string;
  booking_channel: string;
  created_at_utc: string;
  scheduled_start_at_utc: string;
  online_reviewed: boolean;
  has_operational_notes?: boolean;
  financial_status_code?: string;
  outstanding_irr?: number | null;
  finance_draft_eligible?: boolean;
};

const dayBounds = () => {
  const range = tehranDayBoundsUtc(tehranTodayYmd());
  return { start_at_utc: range.start, end_at_utc: range.end };
};

async function rows(page: Page, metric: "today" | "online", online_review = "all") {
  const result: Row[] = [];
  for (let offset = 0;; offset += 100) {
    const args = new URLSearchParams({ ...dayBounds(), metric, offset: String(offset), limit: "100" });
    if (metric === "online") args.set("online_review", online_review);
    const response = await bff(page, "GET", `/api/v1/dashboard/day?${args}`);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    result.push(...response.body?.items as Row[]);
    if (result.length >= Number(response.body?.total)) return result;
  }
}

const rowFor = (page: Page, appointment: string) =>
  page.getByTestId("dashboard-row").and(page.locator(`[data-row-key="${appointment}"]`));

test("H016-F01: posted balances, unbilled bookings and authorized issuance agree across list and filter", async ({ page, browser }, info) => {
  await loginAs(page, credsFromEnv("OWNER"));
  const daily = await rows(page, "today");
  const online = await rows(page, "online");
  const unreviewed = await rows(page, "online", "unreviewed");
  expect(daily.length).toBeGreaterThan(0);
  expect(online.length).toBeGreaterThan(0);
  expect(online.every(row => ["ONLINE_WEB", "ONLINE_BOT"].includes(row.booking_channel) && row.status === "CONFIRMED")).toBe(true);
  const bounds = dayBounds();
  const inDay = (value: string) => Date.parse(value) >= Date.parse(bounds.start_at_utc) &&
    Date.parse(value) < Date.parse(bounds.end_at_utc);
  expect(online.every(row => inDay(row.created_at_utc))).toBe(true);
  expect(daily.every(row => inDay(row.scheduled_start_at_utc))).toBe(true);
  const financeSummary = () => bff(page, "GET", `/api/v1/dashboard/summary?${new URLSearchParams(dayBounds())}`);
  const before = await financeSummary();
  expect(before.status).toBe(200);
  const counts = (list: Row[]) => ({
    total: list.length,
    byStatus: Object.fromEntries([...new Set(list.map(row => row.financial_status_code ?? "UNPROJECTED"))].sort()
      .map(code => {
        const subset = list.filter(row => (row.financial_status_code ?? "UNPROJECTED") === code);
        return [code, { count: subset.length, percent: Number((100 * subset.length / list.length).toFixed(2)),
          draftEligible: subset.filter(row => row.finance_draft_eligible).length }];
      })),
    channels: Object.fromEntries(["MANUAL_STAFF", "ONLINE_WEB", "ONLINE_BOT"]
      .map(channel => [channel, list.filter(row => row.booking_channel === channel).length])),
  });
  const initialCounts = {
    tehranDay: tehranTodayYmd(), daily: counts(daily), online: counts(online),
    onlineScheduledToday: online.filter(row => inDay(row.scheduled_start_at_utc)).length,
    unreviewedToday: counts(online.filter(row => !row.online_reviewed)),
    unreviewedAllDates: counts(unreviewed),
  };
  await writeFile(info.outputPath("compact-finance-distribution.json"), JSON.stringify(initialCounts, null, 2));
  for (const status of ["DRAFT", "UNPAID", "PARTIAL", "PAID", "NO_INVOICE"]) {
    expect(online.some(row => row.financial_status_code === status)).toBe(true);
    expect(unreviewed.some(row => row.financial_status_code === status)).toBe(true);
  }
  const unbilled = online.filter(row => row.financial_status_code === "NO_INVOICE");
  expect(unbilled).toHaveLength(online.length - 4);
  expect(unbilled.every(row => row.outstanding_irr == null && !row.finance_draft_eligible)).toBe(true);
  const filtered = await bff(page, "GET", `/api/v1/dashboard/day?${new URLSearchParams({
    ...bounds, metric: "online", financial_status: "NO_INVOICE", limit: "10", offset: "10",
  })}`);
  expect(filtered.body).toMatchObject({ total: unbilled.length, items: unbilled.slice(10, 20) });
  const eligible = unbilled[0];
  expect(eligible).toBeDefined();
  const invoiceQuery = `/api/v1/finance/invoices?appointment_id=${eligible.appointment_id}&patient_id=${eligible.patient_profile_id}`;
  expect((await bff(page, "GET", invoiceQuery)).body?.items).toEqual([]);
  const quote = await bff(page, "GET",
    `/api/v1/finance/appointments/${eligible.appointment_id}/draft-quote?patient_id=${eligible.patient_profile_id}`);
  expect(quote).toMatchObject({ status: 200, body: { state: "AVAILABLE", can_freeze_tariff: true } });
  await page.goto("/dashboard#dash-online?review=all");
  const table = page.getByTestId("today-schedule");
  const firstEligible = table.getByTestId("finance-status-cell").filter({ hasText: "هنوز صورتحساب ندارد" }).first();
  await expect(firstEligible).toBeVisible();
  await expect(firstEligible.locator(".ds-finance-review-trigger")).toHaveCount(0);
  await expect(firstEligible.locator(".ds-finance-cell-btn svg")).toHaveCount(1); // chevron only
  await page.screenshot({ path: info.outputPath("h016-online-finance-status.png") });
  await page.keyboard.press("Escape");
  const desk = await browser.newPage();
  try {
    await loginAs(desk, { login: "desk.rehab", password: receptionistCreds().password });
    const scoped = await rows(desk, "today");
    expect(scoped.length).toBeGreaterThan(0);
    expect(scoped.every(row => !row.finance_draft_eligible && !row.financial_status_code)).toBe(true);
    const deniedFilter = await bff(desk, "GET", `/api/v1/dashboard/day?${new URLSearchParams({
      ...bounds, financial_status: "NO_INVOICE",
    })}`);
    expect(deniedFilter.body).toMatchObject({ total: 0, items: [] });
    await writeFile(info.outputPath("compact-finance-distribution.json"), JSON.stringify({
      ...initialCounts,
      departmentRestricted: { ...counts(scoped), issuanceHints: 0 },
      authorizedQuote: { state: quote.body?.state, amountIrr: quote.body?.price_irr },
    }, null, 2));
  } finally { await desk.close(); }
  const after = await financeSummary();
  expect(after.body?.finance).toEqual(before.body?.finance);
  expect((await bff(page, "GET", invoiceQuery)).body?.items).toEqual([]);

  const draft = await bff(page, "POST", `/api/v1/finance/appointments/${eligible.appointment_id}/draft`, {
    body: { patient_id: eligible.patient_profile_id, expected_price_irr: quote.body?.price_irr },
    headers: { "Idempotency-Key": "ux76-verify-standalone-draft" },
  });
  expect(draft.status, JSON.stringify(draft.body)).toBeLessThan(300);
  const list = await bff(page, "GET", `/api/v1/dashboard/day?${new URLSearchParams({
    ...bounds, metric: "online", financial_status: "DRAFT", limit: "100",
  })}`);
  expect(list.body?.items).toEqual(expect.arrayContaining([expect.objectContaining({
    appointment_id: eligible.appointment_id, financial_status_code: "DRAFT", outstanding_irr: null,
  })]));
  const stored = await bff(page, "GET", `/api/v1/finance/invoices/${draft.body?.id}`);
  expect(stored.body).toMatchObject({ status: "DRAFT", received_attributed_total: 0, allocations: [] });
});

test("UX69-74-75: real online acknowledgment and distinct accessible Tehran tooltips", async ({ page, browser }, info) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  await loginAs(page, receptionistCreds());
  const available = await rows(page, "online", "unreviewed");
  const todayOnline = await rows(page, "online");
  expect(available.length).toBeGreaterThan(0);
  const onlineMetric = page.getByTestId("dashboard-online");
  await expect(onlineMetric).toHaveText(String(todayOnline.length));
  await onlineMetric.locator("xpath=ancestor::button[1]").click();
  await expect(page).toHaveURL(/#dash-online$/);
  await expect(page.getByTestId("online-mark-reviewed")).toHaveCount(0);
  await page.goto("/dashboard#dash-online");
  await expect(page.getByTestId("dashboard-row").first()).toBeVisible();
  await expect(page.getByTestId("online-mark-reviewed")).toHaveCount(0);
  await expect(page.getByTestId("online-reviewed-chip")).toHaveCount(0);
  const bell = page.getByTestId("notification-bell");
  await bell.getByRole("button").first().click();
  await bell.getByRole("button", { name: /نوبت آنلاین جدید/ }).click();
  await expect(page).toHaveURL(/#dash-online\?open=[\w-]+&review=unreviewed$/);
  await expect(page.getByTestId("appointment-dialog")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/#dash-online$/);
  await expect(page.getByTestId("appointment-dialog")).toHaveCount(0);
  await expect(page.getByTestId("online-mark-reviewed")).toHaveCount(0);
  await page.goto("/dashboard#dash-online?review=unreviewed");
  const action = page.getByTestId("online-mark-reviewed").first();
  await expect(action).toHaveText("تأیید بررسی");
  await expect(action).toHaveClass(/ds-btn-ghost/);
  const alignment = await action.evaluate(button => {
    const cell = button.closest("td")!.getBoundingClientRect();
    const status = button.closest("td")!.querySelector(".ds-ops-badge")!.getBoundingClientRect();
    const review = button.getBoundingClientRect();
    const center = (box: DOMRect) => (box.left + box.right) / 2;
    return [Math.abs(center(status) - center(cell)), Math.abs(center(review) - center(cell))];
  });
  expect(Math.max(...alignment)).toBeLessThanOrEqual(1);
  const appointment = await action.locator("xpath=ancestor::tr[1]").getAttribute("data-row-key");
  const original = available.find(row => row.appointment_id === appointment)!;
  expect(original).toBeDefined();
  const row = rowFor(page, appointment!);
  const time = row.locator(".ds-timestamp-info").first();
  const booked = row.locator(".ds-booking-time");
  await expect(time).not.toHaveAttribute("title");
  await time.focus();
  await expect(page.getByTestId("appointment-time-tooltip")).toContainText(`زمان نوبت: ${formatTehran(original.scheduled_start_at_utc)}`);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await booked.hover();
  await expect(page.getByTestId("booking-time-tooltip")).toContainText(`زمان ثبت رزرو: ${formatTehran(original.created_at_utc)}`);
  await page.screenshot({ path: info.outputPath("online-booked-time-tooltip.png") });
  const channel = row.getByTestId(original.booking_channel === "ONLINE_WEB" ? "channel-web" : "channel-bot");
  await expect(channel).toHaveCSS("cursor", "help");
  await expect(channel).not.toHaveAttribute("title");
  await channel.hover();
  await expect(page.getByTestId("booking-channel-tooltip")).toContainText(original.booking_channel === "ONLINE_WEB" ? "سایت" : "ربات");

  const before = await bff(page, "GET", `/api/v1/appointments/${appointment}`);
  const response = page.waitForResponse(res => res.url().includes(`/online-bookings/${appointment}/review`) && res.request().method() === "POST");
  await row.getByTestId("online-mark-reviewed").click();
  expect((await response).ok()).toBe(true);
  await expect(row).toHaveCount(0);
  const reviewed = await rows(page, "online", "reviewed");
  expect(reviewed).toEqual(expect.arrayContaining([expect.objectContaining({ appointment_id: appointment, online_reviewed: true })]));
  await page.goto("/dashboard#dash-online?review=reviewed");
  // The reviewed row is the only record with a new review in this scenario.
  await expect(page.getByTestId("online-reviewed-chip").first()).toHaveText("بررسی‌شده");
  await page.screenshot({ path: info.outputPath("online-reviewed.png") });
  const after = await bff(page, "GET", `/api/v1/appointments/${appointment}`);
  for (const key of ["status", "aggregate_version", "scheduled_start_at_utc"]) expect(after.body?.[key]).toBe(before.body?.[key]);
  expect(await rows(page, "online", "unreviewed")).toHaveLength(available.length - 1);
  expect(await rows(page, "online")).toHaveLength(todayOnline.length);

  const touch = await browser.newPage({ hasTouch: true, reducedMotion: "reduce" });
  try {
    await loginAs(touch, receptionistCreds());
    await touch.setViewportSize({ width: 390, height: 580 });
    await touch.goto("/dashboard#dash-online?review=all");
    const icon = touch.getByTestId("channel-web").or(touch.getByTestId("channel-bot")).first();
    await icon.tap();
    const tip = touch.getByTestId("booking-channel-tooltip");
    await expect(tip).toBeVisible();
    const box = (await tip.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(7);
    expect(box.x + box.width).toBeLessThanOrEqual(383);
    expect(await tip.evaluate(node => Number.parseFloat(getComputedStyle(node).transitionDuration))).toBeLessThan(.001);
  } finally { await touch.close(); }
});

test("UX70-P01: fill and track radii, actual lengths and RTL direction at 0–100 percent", async ({ page }, info) => {
  await loginAs(page, credsFromEnv("OWNER"));
  const percents = [0, 10, 40, 50, 80, 100];
  await page.route("**/api/v1/dashboard/summary?**", async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.departments = [...percents.map((value, index) => ({
      id: String(index), department_name: `بخش آزمایشی ${value}`, is_active: true,
      scheduled: 10, completed: value / 10, scheduled_open: 10 - value / 10, cancelled: 0, not_performed: 0,
    })), { id: "zero", department_name: "بخش بدون نوبت", is_active: true, scheduled: 0, completed: 0,
      scheduled_open: 0, cancelled: 0, not_performed: 0 }];
    await route.fulfill({ response, json: data });
  });
  await page.reload();
  const table = page.getByTestId("dashboard-department-activity");
  await expect(table.getByRole("progressbar")).toHaveCount(6);
  const measures = await table.getByRole("progressbar").evaluateAll(bars => bars.map(bar => {
    const track = bar.getBoundingClientRect();
    const fill = bar.firstElementChild!;
    const active = fill.getBoundingClientRect();
    return { width: track.width, height: track.height, ratio: active.width / track.width,
      distanceFromRight: track.right - active.right, trackRadius: getComputedStyle(bar).borderRadius,
      fillRadius: getComputedStyle(fill).borderRadius };
  }));
  for (const [index, item] of measures.entries()) {
    expect(item.width).toBeGreaterThanOrEqual(110);
    expect(item.width).toBeLessThanOrEqual(120);
    expect(item.height).toBe(9);
    expect(item.ratio).toBeCloseTo(percents[index] / 100, 2);
    expect(item.distanceFromRight).toBeCloseTo(0, 1);
    expect(item.trackRadius).toBe("999px");
    expect(item.fillRadius).toBe("999px");
  }
  await expect(table.getByRole("row", { name: /بخش بدون نوبت/ })).toContainText("—");
  await table.screenshot({ path: info.outputPath("department-percent-matrix.png") });
  await writeFile(info.outputPath("department-percent-matrix.json"), JSON.stringify(measures, null, 2));
});

test("UX68-N01: history only after first verified note and stays after filtering/withdrawal", async ({ page }, info) => {
  await loginAs(page, receptionistCreds());
  const sample = (await rows(page, "today")).find(row => row.booking_channel === "MANUAL_STAFF" && !row.has_operational_notes)!;
  expect(sample).toBeDefined();
  const path = `/api/v1/appointments/${sample.appointment_id}/operational-notes`;
  expect((await bff(page, "GET", path)).body?.items).toEqual([]);
  await page.goto(`/appointments?view=day&date=${tehranTodayYmd()}&open=${sample.appointment_id}`);
  const drawer = page.getByTestId("appointment-dialog");
  await drawer.getByTestId("appointment-notes-toggle").click();
  const history = drawer.getByTestId("appointment-note-history-link");
  await expect(drawer.getByTestId("appointment-note-add")).toBeEnabled();
  await expect(history).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("note-history-empty.png") });
  await drawer.getByTestId("appointment-note-add").click();
  const body = "این یادداشت برای بررسی تاریخچهٔ پذیرش ثبت شد.";
  await drawer.getByTestId("appointment-note-body").fill(body);
  await drawer.getByTestId("appointment-note-save").click();
  await expect(history).toBeVisible();
  await drawer.getByRole("button", { name: "قابل درج در گزارش", exact: true }).click();
  await expect(drawer.getByTestId("appointment-note-row")).toHaveCount(0);
  await expect(history).toBeVisible();
  await history.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("note-history-filtered.png") });
  // The committed note is now discoverable in today's dashboard without shifting the status.
  await page.goto("/dashboard");
  const schedule = page.getByTestId("today-schedule");
  await schedule.getByTestId("dashboard-day-page-size-select").getByRole("button").click();
  await page.getByRole("option", { name: "50", exact: true }).click();
  const dashboardRow = rowFor(page, sample.appointment_id);
  const marker = dashboardRow.getByTestId("appointment-note-marker");
  await expect(marker).toHaveCSS("cursor", "help");
  await marker.hover();
  await expect(page.getByTestId("appointment-note-tooltip")).toBeVisible();
  const offset = await marker.evaluate(node => {
    const cell = node.closest("td")!.getBoundingClientRect();
    const status = node.closest("td")!.querySelector(".ds-ops-badge")!.getBoundingClientRect();
    return Math.abs((status.left + status.right - cell.left - cell.right) / 2);
  });
  expect(offset).toBeLessThanOrEqual(1);
  await marker.click();
  await expect(drawer.getByTestId("appointment-note-list")).toContainText(body);
  const entries = (await bff(page, "GET", path)).body?.items as { id: string }[];
  const withdrawn = await bff(page, "POST", `${path}/${entries[0].id}/retract`, {
    body: { reason: "ثبت آزمایشی برای تاریخچه کافی بود." },
    headers: { "Idempotency-Key": "ux68-withdrawn-note-case" },
  });
  expect(withdrawn.status).toBeLessThan(300);
  await page.goto(`/appointments?view=day&date=${tehranTodayYmd()}&open=${sample.appointment_id}`);
  await drawer.getByTestId("appointment-notes-toggle").click();
  await expect(history).toBeVisible();
  await history.click();
  await expect(page.getByTestId("appointment-notes-workspace")).toBeVisible();
  await expect(page.getByText("پس‌گرفته‌شده", { exact: false }).first()).toBeVisible();
});

test("UX67-71-72: one correction entry and no implicit exceptional assessment", async ({ page }, info) => {
  await loginAs(page, credsFromEnv("OWNER"));
  const manifest = JSON.parse(await readFile(path.join(process.env.BETA01B_ARTIFACT_DIR!, "demo_dataset_manifest.json"), "utf8"));
  const entry = manifest.acceptance_cases.find((item: { id: string }) => item.id === "COR-01");
  const appointment = new URL(entry.target, "http://localhost").searchParams.get("open");
  // Hold real server replies until all three independently authorized reads
  // have started. A serial waterfall cannot satisfy this assertion.
  const started = new Set<string>();
  const timings: Record<string, number> = {};
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const match = new RegExp(`/api/v1/appointments/${appointment}/(?:exceptional-review|correction-impact)(?:\\?|$)`);
  await page.route(match, async route => {
    const url = new URL(route.request().url());
    const kind = url.pathname.endsWith("exceptional-review") ? "review" : url.searchParams.get("target_status")!;
    started.add(kind);
    timings[kind] = Date.now();
    await gate;
    await route.continue();
  });
  const drawer = page.getByTestId("appointment-dialog");
  const button = drawer.getByTestId("appointment-correct-status");
  try {
    await page.goto(entry.target);
    await expect(button).toHaveCount(1);
    await expect(button).toBeEnabled();
    await expect(drawer.getByRole("link", { name: "رسیدگی به ثبت انجام خدمت" })).toHaveCount(0);
    await expect.poll(() => [...started].sort()).toEqual(["CANCELLED", "NO_SHOW", "review"]);
    await button.click();
    await expect(button).toHaveAttribute("aria-busy", "true");
  } finally { release(); }
  await writeFile(info.outputPath("correction-parallel-starts.json"), JSON.stringify(timings, null, 2));
  const modal = page.getByTestId("appointment-correct-panel");
  await expect(modal.or(page.getByTestId("exceptional-correction-page"))).toBeVisible();
  if (await modal.isVisible()) {
    await expect(modal.getByTestId("appointment-correct-reason")).toHaveCount(0);
    await modal.getByTestId("appointment-correct-target").getByRole("button").click();
    await page.getByRole("option", { name: "لغوشده", exact: true }).click();
    await expect(modal.getByRole("button", { name: "آثار اصلاح وضعیت" })).toHaveAttribute("aria-expanded", "true");
    await expect(modal.getByTestId("appointment-correction-impact")).toContainText("سوابق ثبت‌شده");
    await page.screenshot({ path: info.outputPath("correction-impact.png") });
    await modal.getByTestId("open-exceptional-review").click();
  }
  const exceptional = page.getByTestId("exceptional-correction-page");
  await expect(exceptional).toBeVisible();
  await expect(exceptional.getByTestId("exceptional-plan-facts")).toHaveCount(0);
  await expect(exceptional.getByRole("button", { name: /ثبت نتیجه/ })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("exceptional-explicit-assessment.png") });
  const response = await bff(page, "GET", `/api/v1/appointments/${appointment}`);
  expect(response.body?.status).toBe("COMPLETED");
  await exceptional.getByRole("link", { name: "بازگشت به نمای قبلی" }).click();
  await expect(drawer).toBeVisible();
});

test("UX73-R01: a real committed note survives closing its drawer before the response", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  await loginAs(page, receptionistCreds());
  const record = (await rows(page, "today")).find(row => row.booking_channel === "MANUAL_STAFF" && !row.has_operational_notes);
  expect(record).toBeDefined();
  const appointment = record!.appointment_id;
  const endpoint = `/api/v1/appointments/${appointment}/operational-notes`;
  await page.goto(`/appointments?view=day&date=${tehranTodayYmd()}&open=${appointment}`);
  const drawer = page.getByTestId("appointment-dialog");
  await drawer.getByTestId("appointment-notes-toggle").click();
  const sent = { count: 0, status: 0 };
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**${endpoint}`, async route => {
    if (route.request().method() !== "POST") { await route.continue(); return; }
    sent.count++;
    const authoritative = await route.fetch();
    sent.status = authoritative.status();
    await gate;
    await route.fulfill({ response: authoritative });
  });
  const message = "ثبت آزمایشی برای بررسی نتیجهٔ درخواست پس از بستن دراور.";
  const notice = page.getByTestId("toast-item").filter({ hasText: "یادداشت نوبت ثبت شد" });
  try {
    await drawer.getByTestId("appointment-note-add").click();
    await drawer.getByTestId("appointment-note-body").fill(message);
    await drawer.getByTestId("appointment-note-save").click();
    await expect.poll(() => sent.status).toBeGreaterThanOrEqual(200);
    expect(sent.status).toBeLessThan(300);
    await expect(notice).toHaveCount(0);
    await drawer.getByRole("button", { name: "بستن", exact: true }).click();
    await page.getByRole("button", { name: "بستن بدون ذخیره" }).click();
    await expect(drawer).toHaveCount(0);
    await expect(notice).toHaveCount(0);
    release();
    await expect(notice).toBeVisible();
    await expect(notice).toHaveCount(1);
    const confirmed = await bff(page, "GET", endpoint);
    const records = confirmed.body?.items as { body: string }[];
    expect(records.filter(item => item.body === message)).toHaveLength(1);
    expect(sent.count).toBe(1);
    await page.screenshot({ path: info.outputPath("committed-note-after-drawer-close.png") });
  } finally { release(); }
});
