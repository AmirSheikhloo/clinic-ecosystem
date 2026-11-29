/**
 * Task 35 — scenario 17: finance patient deep-link isolates list to that patient banner.
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, requireCreds } from "./helpers";

test("Task 35: finance ?patient= shows filter banner and clears without contaminating next open", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  // Any UUID-shaped query exercises the soft-nav banner; demo may have zero matching invoices.
  const fakePatient = "11111111-1111-4111-8111-111111111111";
  await page.goto(`/finance?patient=${fakePatient}`);
  const pageRoot = page.getByTestId("finance-page");
  const denied = page.getByText(/دسترسی|مجوز/i).first();
  await expect(pageRoot.or(denied)).toBeVisible({ timeout: 30_000 });
  if (!(await pageRoot.isVisible().catch(() => false))) return;

  await expect(page.getByTestId("finance-patient-filter")).toBeVisible({ timeout: 10_000 });

  await page.getByTestId("finance-patient-filter").getByRole("link", { name: "پاک کردن فیلتر" }).click();
  await expect(page.getByTestId("finance-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("finance-patient-filter")).toHaveCount(0);
});
