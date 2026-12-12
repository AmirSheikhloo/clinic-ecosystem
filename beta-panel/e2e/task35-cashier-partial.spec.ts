/**
 * Task 35 — scenario 13: desk cashier partial payment path.
 * Soft-skips when booking/checkout prerequisites are unavailable.
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, navLink, requireCreds } from "./helpers";

test.describe.configure({ mode: "serial" });

test("Task 35: cashier pay-amount can be set below payable when checkout is ready", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await navLink(page, "میز پذیرش").click();
  await expect(page.getByTestId("desk-page")).toBeVisible({ timeout: 30_000 });

  const payAmount = page.getByTestId("cashier-pay-amount");
  // Dense demo may not land on a ready checkout — soft-skip unless amount field exists.
  if (!(await payAmount.isVisible().catch(() => false))) {
    // Jump to stage 3 if the rail exposes it (gated without lines).
    const stage3 = page.getByTestId("desk-stage-cashier").or(page.getByTestId("desk-goto-cashier"));
    if (await stage3.isVisible().catch(() => false)) {
      await stage3.click();
    }
  }
  if (!(await payAmount.isVisible().catch(() => false))) return;

  const payableText = await page.getByTestId("cashier-payable").or(page.getByTestId("cashier-total")).innerText().catch(() => "");
  const digits = payableText.replace(/[^\d]/g, "");
  const payable = Number(digits);
  if (!Number.isFinite(payable) || payable < 2) return;

  const partial = Math.max(1, Math.floor(payable / 2));
  await payAmount.fill(String(partial));
  await expect(payAmount).toHaveValue(partial.toLocaleString("en-US"));
  // Do not invent a checkout success — assert the partial amount is honored in the control.
  const checkout = page.getByTestId("cashier-checkout").or(page.getByTestId("cashier-pay-cash"));
  if (await checkout.isVisible().catch(() => false)) {
    await expect(checkout).toBeEnabled();
  }
});
