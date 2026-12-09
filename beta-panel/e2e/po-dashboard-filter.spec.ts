import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { loginAs, receptionistCreds } from "./ops-helpers";

test("dashboard holds the table and operational cards during superseded and empty searches", async ({ page }, info) => {
  await loginAs(page, receptionistCreds());
  const table = page.getByTestId("today-schedule").getByRole("table");
  const lower = page.getByTestId("dashboard-role-details");
  const input = page.getByTestId("dashboard-day-search");
  const container = table.locator("..");
  await expect(page.getByTestId("dashboard-row").first()).toBeVisible();
  const populated = await table.boundingBox();
  const start = await lower.boundingBox();
  expect(populated).toBeTruthy();
  expect(start).toBeTruthy();

  let releaseOld = () => {};
  const oldGate = new Promise<void>((resolve) => { releaseOld = resolve; });
  let releaseLatest = () => {};
  const latestGate = new Promise<void>((resolve) => { releaseLatest = resolve; });
  let oldRequested = false;
  let latestRequested = false;
  let failOnce = true;
  await page.route("**/api/v1/dashboard/day?**", async (route) => {
    const term = new URL(route.request().url()).searchParams.get("q");
    if (term === "نتیجه قدیمی ساختگی") {
      oldRequested = true;
      await oldGate;
    } else if (term === "جستجوی ناموجود آزمایشی") {
      latestRequested = true;
      await latestGate;
    } else if (term === "خطای ساختگی آزمایش" && failOnce) {
      failOnce = false;
      await route.fulfill({ status: 503, json: { message: "خطای موقت آزمایشی" } });
      return;
    }
    await route.continue().catch(() => { /* Browser cancels superseded requests. */ });
  });

  try {
    await input.fill("نتیجه قدیمی ساختگی");
    await expect.poll(() => oldRequested).toBe(true);
    await input.fill("جستجوی ناموجود آزمایشی");
    await expect.poll(() => latestRequested).toBe(true);
    await expect(container).toHaveAttribute("data-stale", "true");
    await expect(table.locator("tbody")).toHaveAttribute("inert", "");
    await expect(table.locator("tbody")).toHaveCSS("opacity", "1");
    await expect(container.locator(".ds-table-refresh-label")).toHaveCount(0);
    await expect(container.getByTestId("schedule-refresh-progress")).toBeVisible();
    await expect(page.getByTestId("schedule-search-spinner")).toBeVisible();
    expect((await table.boundingBox())?.height).toBeCloseTo(populated!.height, 0);
    expect(Math.abs((await lower.boundingBox())!.y - start!.y)).toBeLessThan(4);
    await page.screenshot({ path: info.outputPath("dashboard-filter-refresh.png") });

    releaseLatest();
    await expect(table.getByText("هیچ نوبتی مطابق فیلترها پیدا نشد.")).toBeVisible();
    await expect(table.getByRole("columnheader", { name: "وضعیت مالی" })).toBeVisible();
    await expect(page.getByTestId("pagination-footer")).toBeVisible();
    releaseOld();
    await expect(page.getByTestId("dashboard-row")).toHaveCount(0);
    await expect(container.getByTestId("schedule-refresh-progress")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("dashboard-empty-filter.png") });

    await page.getByTestId("clear-all-filters").click();
    const toast = page.getByTestId("toast-item").filter({ hasText: "فیلترها پاک شدند" });
    await expect(toast).toBeVisible();
    const entryGap = await toast.evaluate(node => {
      const entry = node.getAnimations().find(animation => animation instanceof CSSAnimation);
      const controls = [...document.querySelectorAll(
        '.ds-topbar :is(button,a,input)'
      )].filter(control => control.getClientRects().length);
      const gap = () => {
        const toastBox = node.getBoundingClientRect();
        return Math.min(...controls.map(control => {
          const box = control.getBoundingClientRect();
          return Math.max(box.top - toastBox.bottom, toastBox.top - box.bottom,
            box.left - toastBox.right, toastBox.left - box.right);
        }));
      };
      if (!entry) return [gap()];
      const time = entry.currentTime;
      entry.currentTime = 0;
      const start = gap();
      entry.currentTime = time;
      return [start, gap()];
    });
    expect(Math.min(...entryGap)).toBeGreaterThanOrEqual(8);
    await writeFile(info.outputPath("undo-anchor-clearance.json"), JSON.stringify({ entryGap }, null, 2));
    await page.screenshot({ path: info.outputPath("dashboard-toast.png") });
    await expect(page.getByTestId("dashboard-row").first()).toBeVisible();
    await toast.getByRole("button", { name: "بازگردانی" }).click();
    await expect(table.getByText("هیچ نوبتی مطابق فیلترها پیدا نشد.")).toBeVisible();

    await input.fill("خطای ساختگی آزمایش");
    await expect(table.getByRole("button", { name: "تلاش دوباره" })).toBeVisible();
    await table.getByRole("button", { name: "تلاش دوباره" }).click();
    await expect(table.getByText("هیچ نوبتی مطابق فیلترها پیدا نشد.")).toBeVisible();
  } finally {
    releaseOld();
    releaseLatest();
  }
});

test("local filter Undo pauses, expires after ten usable seconds and never restores superseded filters", async ({ page }, info) => {
  await loginAs(page, receptionistCreds());
  await page.setViewportSize({ width: 1024, height: 780 });
  const input = page.getByTestId("dashboard-day-search");
  const clear = page.getByTestId("clear-all-filters");
  const toast = page.getByTestId("toast-item").filter({ hasText: "فیلترها پاک شدند" });
  const progress = toast.getByTestId("toast-progress");
  const undo = toast.getByRole("button", { name: "بازگردانی" });
  const reset = async (term: string) => {
    await input.fill(term);
    await clear.click();
    await expect(toast).toBeVisible();
    await expect(input).toHaveValue("");
  };
  const fraction = () => progress.evaluate(node => new DOMMatrixReadOnly(getComputedStyle(node).transform).a);

  await reset("فیلتر آزمایشی");
  await page.mouse.move(4, 4);
  const started = Date.now();
  await expect.poll(fraction).toBeGreaterThan(.03);
  await expect(progress).toHaveAttribute("data-duration-ms", "10000");
  const duration = Number(await progress.getAttribute("data-duration-ms"));
  await undo.hover();
  const hovered = await fraction();
  await page.waitForTimeout(260);
  expect(await fraction()).toBeCloseTo(hovered, 2);
  await undo.focus();
  await page.mouse.move(4, 4);
  await page.waitForTimeout(260);
  expect(await fraction()).toBeCloseTo(hovered, 2);
  await page.screenshot({ path: info.outputPath("filter-undo-paused.png") });
  await input.focus();
  await expect(toast).toHaveCount(0, { timeout: 12_500 });
  const elapsed = Date.now() - started;
  expect(elapsed).toBeGreaterThan(10_000);
  expect(elapsed).toBeLessThan(12_500);
  await expect(input).toHaveValue("");

  await reset("فیلتر اول");
  await input.fill("فیلتر جدید");
  await expect(toast).toHaveCount(0);
  await expect(input).toHaveValue("فیلتر جدید");
  await clear.click();
  await expect(toast).toHaveCount(1);
  await undo.click();
  await expect(input).toHaveValue("فیلتر جدید");
  await clear.click();
  const close = toast.getByRole("button", { name: "بستن اعلان" });
  await close.focus();
  await page.keyboard.press("Enter");
  await expect(toast).toHaveCount(0);
  await expect(input).toBeFocused();
  await writeFile(info.outputPath("filter-undo-timing.json"), JSON.stringify({ duration, elapsed, hovered }, null, 2));
});

test("dashboard Undo stays reachable through representative real-page scroll positions", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  await loginAs(page, receptionistCreds());
  await expect(page.getByTestId("dashboard-row").first()).toBeVisible();
  const input = page.getByTestId("dashboard-day-search");
  await input.fill("بررسی اسکرول");
  await page.getByTestId("clear-all-filters").click();
  const toast = page.getByTestId("toast-item").filter({ hasText: "فیلترها پاک شدند" });
  await expect(toast).toBeVisible();
  await expect(page.getByTestId("dashboard-row").first()).toBeVisible();
  const id = await toast.getAttribute("data-toast-id");
  await page.mouse.move(4, 4);
  const samples: { x: number; y: number; right: number; bottom: number; width: number; height: number; scroll: number }[] = [];
  for (const fraction of [0, .5, 1, 0]) {
    await page.evaluate(value => {
      const scroller = document.scrollingElement!;
      window.scrollTo(0, (scroller.scrollHeight - scroller.clientHeight) * value);
    }, fraction);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(toast).toBeVisible({ timeout: 1500 });
    await expect(toast).toHaveAttribute("data-toast-id", id!);
    const frame = await toast.evaluate(node => {
      const box = node.getBoundingClientRect();
      const viewport = document.documentElement;
      return { x: box.left, y: box.top, right: box.right, bottom: box.bottom,
        width: viewport.clientWidth, height: viewport.clientHeight, scroll: window.scrollY };
    });
    expect(frame.x).toBeGreaterThanOrEqual(0);
    expect(frame.y).toBeGreaterThanOrEqual(0);
    expect(frame.right).toBeLessThanOrEqual(frame.width);
    expect(frame.bottom).toBeLessThanOrEqual(frame.height);
    if (samples.length) {
      expect(Math.abs(frame.x - samples[0].x)).toBeLessThanOrEqual(1);
      expect(Math.abs(frame.y - samples[0].y)).toBeLessThanOrEqual(1);
    }
    samples.push(frame);
  }
  expect(samples[0].scroll).toBeLessThan(samples[1].scroll);
  expect(samples[1].scroll).toBeLessThan(samples[2].scroll);
  await expect(toast.locator("xpath=ancestor::*[@data-anchor][1]")).toHaveAttribute("data-anchor", "page-top");
  await toast.getByRole("button", { name: "بازگردانی" }).click();
  await expect(input).toHaveValue("بررسی اسکرول");
  await writeFile(info.outputPath("dashboard-undo-scroll.json"), JSON.stringify(samples, null, 2));
});
