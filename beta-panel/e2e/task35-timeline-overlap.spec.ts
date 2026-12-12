/**
 * Task 35 — calendar overlap a11y: timeline events expose lane metadata when overlapping.
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, requireCreds } from "./helpers";

test("Task 35: day timeline events carry accessible labels and optional overlap lanes", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/appointments?view=day");
  await expect(page.getByTestId("appointments-page")).toBeVisible({ timeout: 30_000 });

  const timeline = page.getByTestId("appointments-timeline");
  if (!(await timeline.isVisible().catch(() => false))) return;

  const events = timeline.getByTestId("timeline-event");
  const count = await events.count();
  if (count === 0) return;

  const first = events.first();
  const label = await first.getAttribute("aria-label");
  expect(label && label.length).toBeTruthy();

  // When dense overlaps exist, data-lanes > 1 and aria mentions هم‌پوشانی.
  for (let i = 0; i < Math.min(count, 12); i++) {
    const lanes = await events.nth(i).getAttribute("data-lanes");
    if (lanes && Number(lanes) > 1) {
      await expect(events.nth(i)).toHaveAttribute("aria-label", /هم‌پوشانی/);
      return;
    }
  }
});
