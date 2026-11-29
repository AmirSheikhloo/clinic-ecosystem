import { chromium } from "@playwright/test";
import fs from "node:fs";

async function main() {
  const OUT = "/opt/cursor/artifacts/task35-screenshots/softnav";
  fs.mkdirSync(OUT, { recursive: true });
  const BASE = process.env.BETA01B_PANEL_BASE_URL || "http://127.0.0.1:50310";
  const browser = await chromium.launch();
  const page = await browser.newPage({ locale: "fa-IR" });
  await page.goto(`${BASE}/login`);
  await page.evaluate(() => fetch("/api/auth/csrf", { credentials: "same-origin" }));
  await page.waitForTimeout(300);
  await page.getByTestId("login-identifier").fill(process.env.BETA02_OWNER_LOGIN || "owner@beta02.test");
  await page.getByTestId("login-password").fill(process.env.BETA02_OWNER_PASSWORD || "Clinic123!");
  await page.getByTestId("login-submit").click();
  await page.waitForURL(/\/(dashboard|desk)/, { timeout: 45_000 });
  async function shot(name: string, path: string, w = 1440, h = 900) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`${BASE}${path}`);
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
    console.log("wrote", name);
  }
  await shot("finance-status-posted", "/finance?status=POSTED");
  await shot("waitlist-status-contacted", "/waitlist?status=CONTACTED");
  await shot("patients-register", "/patients?register=1");
  await shot("catalog-q", "/catalog?q=%D9%88%DB%8C%D8%B2%DB%8C%D8%AA");
  await shot("desk-stage-rail", "/desk");
  await shot("finance-status-posted-390", "/finance?status=POSTED", 390, 844);
  await shot("waitlist-contacted-768", "/waitlist?status=CONTACTED", 768, 1024);
  await browser.close();
  console.log("count", fs.readdirSync(OUT).length);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
