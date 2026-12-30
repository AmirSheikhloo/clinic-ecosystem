import { expect, test } from "@playwright/test";
import { credsFromEnv, deskRegisterPatient, loginAs, pickComboboxOption } from "./ops-helpers";

test("desk validates time and previews stock and split payment without submitting", async ({ page }) => {
  await loginAs(page, credsFromEnv("OWNER"), "owner");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/desk");
  await deskRegisterPatient(page, "بیمار", "آزمایشی");
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/api\/(v1\/)?(appointments|finance)/.test(r.url())) writes.push(r.url());
  });
  const ui = (id: string) => page.getByTestId(id);
  await ui("visit-hour").fill("24");
  await expect(ui("visit-hour")).not.toHaveValue("24");
  await ui("visit-hour").fill("11");
  await expect(ui("visit-minute")).toBeFocused();
  await ui("visit-minute").fill("45");
  await ui("visit-minute").press("Enter");
  await ui("product-tab").click();
  const first = ui("sale-product").locator("option").filter({ hasText: /قلم/ }).first();
  await expect(first).toBeAttached();
  await pickComboboxOption(page, "sale-product", await first.innerText());
  await ui("add-product").click();
  await page.getByLabel("افزایش تعداد").click();
  await expect(ui("invoice-line")).toContainText("2");
  await page.getByLabel("کاهش تعداد").click();
  await ui("service-tab").click();
  await expect(ui("visit-minute")).toHaveValue("45");
  for (let iteration=0;iteration<3;iteration++){
    await ui("product-tab").click();
    await expect(ui("selected-patient")).toHaveCount(1);
    await ui("service-tab").click();
    await expect(ui("selected-patient")).toHaveCount(1);
  }
  for (const [width, height] of [
    [1024, 768],
    [1280, 720],
    [1366, 768],
    [1920, 1080],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(1);
  }
  await ui("selected-patient-edit").click();
  await ui("patient-last-name").fill("آزمایشی جدید");
  await ui("patient-save").click();
  await expect(ui("summary-patient")).toHaveText("بیمار آزمایشی جدید");
  await expect(ui("invoice-line")).toHaveCount(1);
  await ui("desk-goto-review").click();
  await expect(ui("invoice-patient")).toHaveText("بیمار آزمایشی جدید");
  await ui("cashier-pay-split").click();
  await ui("pay-CASH").fill("100");
  await ui("pay-POS").fill("200");
  await expect(ui("payment-remaining")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("desk-split.png") });
  await page.keyboard.press("Escape");
  await expect(ui("desk-review-confirm")).toHaveCount(0);
  await expect(ui("invoice-line")).toHaveCount(1);
  await expect(ui("selected-patient")).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath("desk-items.png"), fullPage: true });
  expect(writes).toEqual([]);
});
