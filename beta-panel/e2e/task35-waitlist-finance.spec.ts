/**
 * Task 35 — waitlist management + finance workspace comprehension.
 */
import { expect, test } from "@playwright/test";
import {
  assertRtlDocument,
  loginAsReceptionist,
  navLink,
  requireCreds,
} from "./helpers";

test.describe.configure({ mode: "serial" });

test("Task 35: waitlist filters/create + finance Persian status labels", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);
  await assertRtlDocument(page);

  await navLink(page, "لیست انتظار").click();
  await expect(page.getByTestId("waitlist-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("waitlist-filters")).toBeVisible();
  await expect(page.getByTestId("waitlist-status-filter")).toBeVisible();
  await page.getByTestId("waitlist-toggle-create").click();
  await expect(page.getByTestId("waitlist-create-form")).toBeVisible();
  await expect(page.getByTestId("waitlist-patient-search")).toBeVisible();
  await expect(page.getByTestId("waitlist-service-select")).toBeVisible();
  await expect(page.getByTestId("waitlist-create-submit")).toBeVisible();
  // Toggle again collapses the create form (Task 35 waitlist create affordance).
  await page.getByTestId("waitlist-toggle-create").click();
  await expect(page.getByTestId("waitlist-create-form")).toHaveCount(0);
  // Existing seeded OPEN rows should not show raw English OPEN as badge text.
  const items = page.getByTestId("waitlist-item");
  if (await items.count()) {
    const badgeText = await items.first().locator(".ds-badge, [class*=\"badge\"], span").first().innerText().catch(() => "");
    const body = await items.first().innerText();
    expect(body.includes("باز") || body.includes("تماس") || !body.match(/\bOPEN\b/)).toBeTruthy();
    void badgeText;
  }

  await navLink(page, "امور مالی").click();
  await expect(page.getByTestId("finance-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("finance-summary")).toBeVisible({ timeout: 30_000 });
  const invoice = page.getByTestId("finance-invoice").first();
  await expect(invoice).toBeVisible({ timeout: 30_000 });
  const invText = await invoice.innerText();
  expect(invText).not.toMatch(/\bUNPAID\b|\bPAID\b|\bPARTIAL\b/);
  await page.getByTestId("finance-open-invoice").first().click();
  await expect(page.getByTestId("finance-invoice-detail")).toBeVisible({ timeout: 30_000 });
  const detailText = await page.getByTestId("finance-invoice-detail").innerText();
  expect(detailText).not.toMatch(/\bUNPAID\b|\bPOSTED\b/);
});
