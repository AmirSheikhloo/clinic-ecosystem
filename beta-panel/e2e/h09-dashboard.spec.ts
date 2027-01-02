import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { loginAs, receptionistCreds } from "./ops-helpers";

test("initial schedule loading retains column geometry and reports accessible busy state with reduced motion", async ({ page }, info) => {
  await loginAs(page, receptionistCreds());
  await page.setViewportSize({ width: 1280, height: 760 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  let release = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/dashboard/day?**", async route => {
    await pending;
    await route.continue().catch(() => {});
  });
  try {
    await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
    const schedule = page.getByTestId("today-schedule");
    const table = schedule.getByRole("table");
    const shell = table.locator("..");
    const placeholders = table.getByTestId("schedule-skeleton-row");
    await expect(placeholders).toHaveCount(5);
    await expect(placeholders.first().locator(".ds-skeleton").first()).toHaveCSS("animation-name", "none");
    await expect(shell).toHaveAttribute("aria-busy", "true");
    await expect(schedule.getByRole("status").filter({ hasText: "در حال دریافت نوبت‌ها" })).toHaveCount(1);
    const columns = () => table.getByRole("columnheader").evaluateAll(nodes =>
      nodes.map(node => node.getBoundingClientRect().width));
    const before = await columns();
    await schedule.getByTestId("dashboard-day-toolbar").scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("schedule-initial.png") });
    release();
    await expect(schedule.getByTestId("dashboard-row").first()).toBeVisible();
    await expect(placeholders).toHaveCount(0);
    await expect(shell).not.toHaveAttribute("aria-busy", "true");
    const after = await columns();
    expect(after).toEqual(before);
    await writeFile(info.outputPath("schedule-geometry.json"), JSON.stringify({ before, after }, null, 2));
  } finally { release(); }
});
