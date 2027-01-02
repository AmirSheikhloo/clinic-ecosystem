import { expect, test } from "@playwright/test";
import { tehranTodayYmd } from "../lib/tehran";
import { bff, credsFromEnv, loginAs } from "./ops-helpers";

test("stock expiry alerts filter stocked lots by the selected horizon", async ({ page }) => {
  await loginAs(page, credsFromEnv("MANAGER"), "manager");
  const code = "EXP-" + Date.now();
  const item = await bff(page, "POST", "/api/v1/ops/inventory/items", {
    headers: { "Idempotency-Key": code + "-item" },
    body: { item_code: code, item_name: "کالای آزمایشی انقضا", unit_code: "EA",
      quantity_scale: 0, is_lot_tracked: true, requires_expiry: true },
  });
  expect(item.status).toBe(200);
  const start = new Date(`${tehranTodayYmd()}T12:00:00Z`);
  start.setUTCDate(start.getUTCDate() + 10);
  const lot = await bff(page, "POST", "/api/v1/ops/inventory/receipts", {
    headers: { "Idempotency-Key": code + "-lot" },
    body: { item_id: item.body?.id, lot_code: code, quantity: 3,
      expires_on: start.toISOString().slice(0, 10), reason_code: "SYNTHETIC_INTAKE" },
  });
  expect(lot.status).toBe(200);
  await page.setViewportSize({ width: 820, height: 1100 });
  await page.goto("/ops");
  await page.getByTestId("inventory-search").fill(code);
  const row = page.getByTestId("inventory-lot").filter({ hasText: code });
  await expect(row).toBeVisible();
  await page.getByTestId("inventory-expiry-soon").click();
  await expect(row).toBeVisible();
  await page.getByTestId("inventory-expiry-alerts").scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("inventory-expiry-tablet.png") });
  await page.getByTestId("inventory-expiry-window").getByRole("button").click();
  await page.getByTestId("inventory-expiry-window-panel").getByRole("option", { name: "7 روز", exact: true }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByTestId("inventory-expiry-soon")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("inventory-expiry-expired").click();
  await expect(row).toHaveCount(0);
  await expect(page.getByTestId("inventory-expiry-expired")).toHaveAttribute("aria-pressed", "true");
});
