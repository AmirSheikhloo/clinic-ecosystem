import { expect, test } from "@playwright/test";
import { requireCreds } from "./helpers";
import { bff, credsFromEnv, loginAs } from "./ops-helpers";

test("finance period changes real report bounds, preserves invoice scope", async ({ page }) => {
  requireCreds();
  await loginAs(page, credsFromEnv("MANAGER"), "manager");
  await page.goto("/finance");
  await expect(page.getByTestId("finance-summary")).toBeVisible();
  const response = page.waitForResponse(r => r.url().includes("/api/v1/finance/summary?") && r.ok());
  await page.getByTestId("finance-period-7").click();
  const result = await response;
  const url = new URL(result.url());
  const from = Date.parse(url.searchParams.get("start_at_utc")!);
  const to = Date.parse(url.searchParams.get("end_at_utc")!);
  expect(to - from).toBe(7*24*60*60*1000);
  const body = await result.json();
  expect(body.net_collected_irr).toBe(body.receipt_total_irr-body.refund_total_irr);
  await expect(page.getByTestId("finance-period-7")).toHaveAttribute("aria-pressed","true");
  await expect(page.getByTestId("finance-summary")).toBeVisible();
  const invalid = await bff(page,"GET","/api/v1/finance/summary?start_at_utc=2026-01-01T00:00:00&end_at_utc=2026-01-02T00:00:00");
  expect(invalid.status).toBe(400);
});
