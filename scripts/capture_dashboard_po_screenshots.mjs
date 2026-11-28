#!/usr/bin/env node
/** Capture dashboard PO visual evidence against a running preview stack. */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const BASE = process.env.BETA01B_PANEL_BASE_URL || "http://127.0.0.1:33319";
const USER = process.env.BETA01B_RECEPTIONIST_LOGIN || "receptionist@beta01b.test";
const PASS = process.env.BETA01B_RECEPTIONIST_PASSWORD || "Clinic123!";
const OUT = process.env.DASH_SHOT_DIR || "/opt/cursor/artifacts/dashboard-po-f4475ad";

fs.mkdirSync(OUT, { recursive: true });

const widths = [1920, 1440, 1280, 768, 375];

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ locale: "fa-IR", timezoneId: "Asia/Tehran" });
const page = await context.newPage();

await page.setViewportSize({ width: 1440, height: 900 });
await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
await page.getByLabel(/ایمیل|نام کاربری|ورود/i).first().fill(USER).catch(async () => {
  await page.locator('input[type="email"], input[name="username"], input[name="email"]').first().fill(USER);
});
await page.locator('input[type="password"]').fill(PASS);
await page.getByRole("button", { name: /ورود/ }).click();
await page.waitForURL(/dashboard|desk|\//, { timeout: 30_000 });
await page.goto(`${BASE}/dashboard`, { waitUntil: "networkidle" });
await page.getByTestId("dashboard-page").waitFor({ timeout: 30_000 });
await page.getByTestId("dashboard-count").waitFor({ timeout: 30_000 });

const notes = [];
for (const w of widths) {
  await page.setViewportSize({ width: w, height: w < 768 ? 812 : 900 });
  await page.waitForTimeout(400);
  const file = path.join(OUT, `dashboard-${w}.png`);
  await page.screenshot({ path: file, fullPage: true });
  notes.push(file);
}

await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(300);

const clock = await page.getByTestId("tehran-clock").innerText().catch(() => "");
const account = await page.getByTestId("current-user").innerText().catch(() => "");
const job = await page.getByTestId("account-job-title").innerText().catch(() => "");
const title = await page.getByRole("heading").first().innerText().catch(() => "");
const greetingCount = await page.getByTestId("dashboard-greeting").count();
const todayInteractive = await page.getByTestId("dashboard-count-card").getAttribute("data-interactive");
const financeSample = await page.getByTestId("finance-status-cell").first().innerText().catch(() => "");
const opsSample = await page.locator("[data-testid='ops-status-badge'], .ds-ops-badge").first().innerText().catch(() => "");

if (await page.getByTestId("dashboard-online").count()) {
  await page.getByTestId("dashboard-online").click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(OUT, "dashboard-online-metric.png"), fullPage: true });
}

if (await page.getByTestId("schedule-filter-toggle").count()) {
  await page.getByTestId("schedule-filter-toggle").click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, "dashboard-filters-open.png"), fullPage: true });
} else if (await page.getByRole("button", { name: /فیلتر/ }).count()) {
  await page.getByRole("button", { name: /فیلتر/ }).first().click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, "dashboard-filters-open.png"), fullPage: true });
}

if (await page.getByTestId("notification-bell").count()) {
  await page.getByTestId("notification-bell").click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, "dashboard-notifications.png"), fullPage: false });
}

const report = {
  tip: "f4475ad",
  base: BASE,
  title,
  greetingCount,
  clock,
  account,
  job,
  todayInteractive,
  financeSample,
  opsSample,
  shots: fs.readdirSync(OUT).filter((f) => f.endsWith(".png")),
};
fs.writeFileSync(path.join(OUT, "notes.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();
