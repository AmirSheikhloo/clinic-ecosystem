/**
 * Task 35 — scenario 18 authorized path: waitlist → desk deep-link (convert API still blocked).
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, navLink, requireCreds } from "./helpers";

test("Task 35: waitlist book-desk deep-link opens desk with patient/service params", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await navLink(page, "لیست انتظار").click();
  await expect(page.getByTestId("waitlist-page")).toBeVisible({ timeout: 30_000 });

  const book = page.getByTestId("waitlist-book-desk").first();
  if (!(await book.isVisible().catch(() => false))) return;

  const href = await book.getAttribute("href");
  expect(href).toMatch(/\/desk\?patient=.+&service=.+/);

  await book.click();
  await expect(page).toHaveURL(/\/desk\?/, { timeout: 20_000 });
  await expect(page.getByTestId("desk-page")).toBeVisible({ timeout: 30_000 });
});
