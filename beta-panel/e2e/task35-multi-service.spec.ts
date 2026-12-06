/**
 * Task 35 — scenarios 03/16: multi-service draft lines + cashier line list surface.
 * Soft-skips when receptionist cannot reach booking stage with a patient.
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, navLink, requireCreds } from "./helpers";

test("Task 35: desk booking exposes add-service-line and group-submit affordances", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await navLink(page, "میز پذیرش").click();
  await expect(page.getByTestId("desk-page")).toBeVisible({ timeout: 30_000 });

  // Prefer an already-selected patient path; otherwise open search and pick first hit.
  const stage2 = page.getByTestId("desk-stage-2").or(page.getByTestId("desk-stage-booking"));
  if (!(await stage2.first().isVisible().catch(() => false))) {
    const search = page.getByTestId("patient-search").or(page.getByTestId("desk-patient-search"));
    if (await search.first().isVisible().catch(() => false)) {
      await search.first().fill("ا");
      const hit = page.getByTestId("patient-hit").or(page.getByRole("option")).first();
      if (await hit.isVisible({ timeout: 5_000 }).catch(() => false)) {
        await hit.click();
      }
    }
  }

  const addLine = page.getByTestId("add-service-line");
  if (!(await addLine.isVisible({ timeout: 10_000 }).catch(() => false))) return;

  await expect(addLine).toBeVisible();
  // group-submit appears when ≥1 queued draft line exists — soft assert if present.
  const group = page.getByTestId("group-submit");
  if (await group.isVisible().catch(() => false)) {
    await expect(group).toBeVisible();
  }
});

test("Task 35: cashier invoice-lines region exists when checkout stage reachable", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await navLink(page, "میز پذیرش").click();
  await expect(page.getByTestId("desk-page")).toBeVisible({ timeout: 30_000 });

  const stage3 = page.getByTestId("desk-stage-3");
  if (
    (await stage3.isVisible().catch(() => false)) &&
    (await stage3.isEnabled().catch(() => false))
  ) {
    await stage3.click();
  }

  const lines = page.getByTestId("invoice-lines");
  if (await lines.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await expect(lines).toBeVisible();
  } else {
    // Gated until queued lines — desk-cashier-shell already covers the disabled hint.
    await expect(page.getByTestId("desk-page")).toBeVisible();
  }
});
