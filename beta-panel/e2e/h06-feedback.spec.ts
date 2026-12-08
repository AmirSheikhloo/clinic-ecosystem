import path from "node:path";
import { writeFile } from "node:fs/promises";
import { build } from "esbuild";
import { expect, test, type Page } from "@playwright/test";

let bundle: string;
test.beforeAll(async () => {
  const result = await build({
    absWorkingDir: process.cwd(), entryPoints: [path.join("e2e", "fixtures", "feedback-workspace.tsx")],
    bundle: true, write: false, jsx: "automatic", platform: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  bundle = result.outputFiles[0].text;
});

async function openFeedback(page: Page) {
  await page.goto("/login");
  const styles = await page.locator('link[rel="stylesheet"]').evaluateAll(nodes =>
    nodes.map(node => (node as HTMLLinkElement).outerHTML));
  expect(styles.length).toBeGreaterThan(0);
  await page.route("**/__h06_feedback", async route => {
    await route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html><html dir="rtl" lang="fa"><head><meta name="viewport" content="width=device-width">${styles.join("")}</head><body><div id="feedback-fixture"></div></body></html>`,
    });
  });
  await page.goto("/__h06_feedback");
  await page.addScriptTag({ content: bundle });
  await page.getByRole("button", { name: "باز کردن دراور" }).click();
  await page.getByRole("button", { name: "باز کردن پنجره" }).click();
  const modal = page.getByTestId("feedback-modal");
  await expect(modal).toBeVisible();
  for (const name of ["feedback-drawer", "feedback-modal"]) {
    await page.getByTestId(name).evaluate(async node => {
      await Promise.allSettled(node.getAnimations().map(animation => animation.finished));
    });
  }
  return modal;
}

async function geometry(page: Page) {
  return page.evaluate(() => {
    return [window.scrollY, ...["feedback-background", "feedback-drawer", "feedback-modal", "feedback-marker"].flatMap(testId => {
      const element = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
      const box = element.getBoundingClientRect();
      return [box.x, box.y, box.width, box.height, element.querySelector(".ds-dialog-body")?.scrollTop ?? element.scrollTop];
    })];
  });
}

for (const width of [390, 1440]) {
  test.describe(`feedback at ${width}px`, () => {
    test.use({ viewport: { width, height: 760 }, hasTouch: width === 390, reducedMotion: width === 390 ? "reduce" : "no-preference" });

    test("nested dialog feedback exposes queued alerts and distinct actions without geometry changes", async ({ page }, info) => {
      const modal = await openFeedback(page);
      const before = await geometry(page);
      await modal.getByRole("button", { name: "ارسال مجموعه اعلان" }).click();
      const region = modal.getByTestId("toast-region");
      await expect(region.getByTestId("toast-item")).toHaveCount(4);
      const queue = region.getByTestId("toast-queued");
      await expect(queue).toHaveAccessibleName("نمایش 4 اعلان دیگر");
      if (width === 390) await queue.tap();
      else { await queue.focus(); await page.keyboard.press("Enter"); }
      await expect(queue).toHaveAttribute("aria-expanded", "true");
      await expect(region.getByTestId("toast-item")).toHaveCount(8);
      await expect(region.getByText("اعلان ماندگار 2", { exact: true })).toHaveCount(1);
      await expect(region.getByTestId("toast-progress")).toHaveCount(0);
      if (width === 390) await expect(region.getByTestId("toast-item").first()).toHaveCSS("animation-name", "none");
      expect(Math.max(...(await geometry(page)).map((value, index) => Math.abs(value - before[index])))).toBeLessThan(.5);
      await modal.screenshot({ path: info.outputPath(`feedback-queue-${width}.png`), animations: "disabled" });
      const second = region.getByRole("button", { name: "بررسی دوم", exact: true });
      if (width === 390) await second.tap();
      else { await second.focus(); await page.keyboard.press("Enter"); }
      await expect(page.getByTestId("feedback-background").locator("output")).toHaveText("دوم");
      await expect(region.getByRole("button", { name: "بررسی اول" })).toBeVisible();
      await expect(region.getByTestId("toast-item")).toHaveCount(7);
      await region.getByRole("button", { name: "نمایش اعلان‌های کمتر" }).click();
      await expect(region.getByTestId("toast-item")).toHaveCount(4);
      expect(Math.max(...(await geometry(page)).map((value, index) => Math.abs(value - before[index])))).toBeLessThan(.5);
      await page.keyboard.press("Escape");
      await expect(modal).toHaveCount(0);
      await expect(page.getByTestId("feedback-drawer").getByRole("button", { name: "باز کردن پنجره" })).toBeFocused();
      await expect(page.getByTestId("feedback-drawer").getByTestId("toast-item")).toHaveCount(4);
    });
  });
}

test("only timed success advances, pauses on hover and focus, and leaves persistent errors available", async ({ page }) => {
  const modal = await openFeedback(page);
  const trigger = modal.getByRole("button", { name: "ارسال موفقیت و خطا" });
  const before = await geometry(page);
  await trigger.click();
  const persistent = modal.getByTestId("toast-item").filter({ hasText: "خطای قابل پیگیری" });
  const timed = modal.getByTestId("toast-item").filter({ hasText: "عملیات ذخیره شد" });
  const progress = timed.getByTestId("toast-progress");
  const matrix = () => progress.evaluate(node => {
    const value = getComputedStyle(node).transform;
    return value === "none" ? 0 : new DOMMatrixReadOnly(value).a;
  });
  await expect.poll(matrix).toBeGreaterThan(.04);
  await timed.hover();
  const hoverValue = await matrix();
  await page.waitForTimeout(220);
  expect(await matrix()).toBeCloseTo(hoverValue, 2);
  await page.mouse.move(5, 5);
  await expect.poll(matrix).toBeGreaterThan(hoverValue + .02);
  const close = timed.getByRole("button", { name: "بستن اعلان" });
  await close.focus();
  const focusValue = await matrix();
  await page.waitForTimeout(220);
  expect(await matrix()).toBeCloseTo(focusValue, 2);
  await page.keyboard.press("Enter");
  await expect(trigger).toBeFocused();
  await expect(timed).toHaveCount(0);
  await expect(persistent.getByTestId("toast-progress")).toHaveCount(0);
  await expect(persistent).toBeVisible();
  expect(Math.max(...(await geometry(page)).map((value, index) => Math.abs(value - before[index])))).toBeLessThan(.5);
  await trigger.click();
  await page.mouse.move(5, 5);
  const started = Date.now();
  await expect(persistent).toHaveCount(1);
  await expect.poll(matrix).toBeGreaterThan(.75);
  await expect(timed).toHaveCount(0);
  expect(Date.now() - started).toBeGreaterThan(2600);
  await expect(persistent).toBeVisible();
});

test("ordinary nested dialog notifications keep overflow visible throughout their exit", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 500 });
  const modal = await openFeedback(page);
  await page.addStyleTag({ content: ".ds-toast-region::-webkit-scrollbar {width:14px;background:#ddd}" });
  await modal.getByRole("button", { name: "ارسال موفقیت و خطا" }).click();
  await page.mouse.move(1, 1);
  const region = modal.getByTestId("toast-region");
  await expect(region).toHaveCSS("overflow-y", "visible");
  const frameCapture = region.evaluate(async node => {
    const frames: { mode: string; overflow: string; scrollbar: number; width: number }[] = [];
    const start = performance.now();
    while (performance.now() - start < 3600) {
      const leaving = node.querySelector(".ds-toast-leaving");
      frames.push({ mode: leaving ? "exit" : "ordinary", overflow: getComputedStyle(node).overflowY,
        scrollbar: node.offsetWidth - node.clientWidth, width: node.getBoundingClientRect().width });
      if (frames.some(frame => frame.mode === "exit") && node.querySelectorAll(".ds-toast").length === 1) break;
      await new Promise(requestAnimationFrame);
    }
    return frames;
  });
  await page.screenshot({ path: info.outputPath("toast-ordinary.png") });
  await page.waitForFunction(() => document.querySelector(".ds-toast-region .ds-toast-leaving"), null, { timeout: 4500 });
  await page.screenshot({ path: info.outputPath("toast-exit.png") });
  const frames = await frameCapture;
  expect(frames.filter(frame => frame.mode === "exit").length).toBeGreaterThan(1);
  expect(frames.every(frame => frame.overflow === "visible" && frame.scrollbar === 0 && frame.width === frames[0].width)).toBe(true);
  await writeFile(info.outputPath("toast-overflow.json"), JSON.stringify(frames, null, 2));
});
