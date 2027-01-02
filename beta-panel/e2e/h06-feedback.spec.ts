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

async function openFixture(page: Page) {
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
}

async function openFeedback(page: Page) {
  await openFixture(page);
  await page.getByRole("button", { name: "باز کردن دراور", exact: true }).click();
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
    test.use({ viewport: { width, height: width === 390 ? 850 : 760 }, hasTouch: width === 390, reducedMotion: width === 390 ? "reduce" : "no-preference" });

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
      await page.screenshot({ path: info.outputPath(`feedback-queue-${width}.png`), animations: "disabled" });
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
  await page.setViewportSize({ width: 390, height: 580 });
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

function notice(page: Page, message: string) {
  return page.getByTestId("toast-item").filter({ hasText: message });
}

async function placement(page: Page, message: string) {
  const card = notice(page, message);
  await expect(card).toBeVisible();
  return card.evaluate(node => {
    const host = node.closest<HTMLElement>(".ds-toast-host")!;
    const viewport = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };
    const box = node.getBoundingClientRect();
    const panel = node.closest('[role="dialog"]');
    const controls = [...(panel ?? document.body).querySelectorAll('button, a[href], input')]
      .filter(control => !host.contains(control) && !control.closest("[inert]") && control.getClientRects().length);
    const gaps = controls.map(control => {
      const target = control.getBoundingClientRect();
      return Math.max(box.top - target.bottom, target.top - box.bottom,
        box.left - target.right, target.left - box.right);
    });
    return { anchor: host.dataset.anchor, id: (node as HTMLElement).dataset.toastId,
      bounds: box.toJSON(), viewport, closest: Math.min(...gaps), scroll: window.scrollY,
      remaining: Number(node.querySelector("[data-remaining-ms]")?.getAttribute("data-remaining-ms")) };
  });
}

for (const [width, height] of [[390, 420], [768, 580], [1024, 850], [1280, 580], [1440, 850]]) {
  test(`UX73-P${width}: standalone geometry with classic scrollbar during scroll and resize`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    await openFixture(page);
    await page.addStyleTag({ content: "html {scrollbar-gutter:stable} ::-webkit-scrollbar {width:14px;height:14px}" });
    await page.getByRole("button", {name:"ارسال اعلان صفحه"}).click();
    await page.mouse.move(1, 1);
    const initial = await placement(page, "پیام صفحه");
    const samples = [initial];
    for (const top of [180, 100_000, 0]) {
      await page.evaluate(value => window.scrollTo(0, value), top);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      samples.push(await placement(page, "پیام صفحه"));
    }
    for (const frame of samples) {
      expect(frame.id).toBe(initial.id);
      expect(frame.anchor).toBe("page-top");
      expect(Math.abs(frame.bounds.left - initial.bounds.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(frame.bounds.top - initial.bounds.top)).toBeLessThanOrEqual(1);
      expect(frame.bounds.left).toBeGreaterThanOrEqual(15);
      expect(frame.bounds.right).toBeLessThan(frame.viewport.width);
      expect(frame.bounds.bottom).toBeLessThan(frame.viewport.height);
      expect(frame.remaining).toBeLessThanOrEqual(initial.remaining);
    }
    await writeFile(info.outputPath(`toast-geometry-${width}.json`), JSON.stringify(samples, null, 2));
    await page.screenshot({ path: info.outputPath(`toast-page-${width}.png`) });
  });
}

test.describe("zoomed touch feedback", () => {
  // A 768×580 physical viewport at 125% browser zoom has about 614×464 CSS pixels.
  test.use({ viewport: { width: 614, height: 464 }, deviceScaleFactor: 1.25, hasTouch: true, reducedMotion: "reduce" });

  test("UX73-Z01: a 125% zoom-equivalent layout keeps a long Persian Undo usable by touch", async ({ page }, info) => {
    await openFixture(page);
    expect(await page.evaluate(() => window.devicePixelRatio)).toBe(1.25);
    await page.getByRole("button", { name: "آزمایش بازگردانی صفحه" }).tap();
    const message = "فیلتر آزمایشی پاک شد";
    const card = notice(page, message);
    const frame = await placement(page, message);
    const viewport = await page.evaluate(() => ({ width: visualViewport!.width, height: visualViewport!.height }));
    expect(frame.bounds.right).toBeLessThanOrEqual(viewport.width - 15);
    expect(frame.bounds.bottom).toBeLessThanOrEqual(viewport.height - 15);
    expect(frame.anchor).toBe("page-top");
    expect(frame.bounds.top).toBeGreaterThanOrEqual(15);
    await page.screenshot({ path: info.outputPath("toast-zoom-125-touch.png") });
    await card.getByRole("button", { name: "بازگردانی آزمایشی" }).tap();
    await expect(page.getByTestId("feedback-background").locator("output")).toHaveText("بازگردانی شد");
    await expect(card).toHaveCount(0);
  });
});

test("UX73-X01: same notification survives nested modal, drawer and page transfer once", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  const modal = await openFeedback(page);
  await modal.getByTestId("feedback-marker").dblclick();
  const inner = page.getByTestId("feedback-inner");
  await inner.getByRole("button", { name: "ارسال اعلان داخلی" }).click();
  await page.mouse.move(1, 1);
  const message = "نتیجهٔ پنجرهٔ داخلی";
  const frames = [await placement(page, message)];
  await expect(inner.getByRole("status")).toHaveText(message);
  await page.screenshot({ path: info.outputPath("01-modal-toast.png") });
  await page.keyboard.press("Escape");
  await expect(inner).toHaveCount(0);
  await expect(modal.getByTestId("toast-item")).toHaveCount(1);
  frames.push(await placement(page, message));
  await expect(modal.getByRole("status")).toHaveText("");
  await page.screenshot({ path: info.outputPath("02-parent-modal-toast.png") });
  await modal.getByRole("button", { name: "بستن", exact: true }).click();
  const drawer = page.getByTestId("feedback-drawer");
  await expect(drawer.getByTestId("toast-item")).toHaveCount(1);
  frames.push(await placement(page, message));
  expect(frames[2].anchor).toBe("drawer-adjacent");
  await page.screenshot({ path: info.outputPath("03-drawer-toast.png") });
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  frames.push(await placement(page, message));
  await expect(page.locator('.ds-toast-host [role="status"]')).toHaveText("");
  await expect(page.getByRole("button", { name: "باز کردن دراور", exact: true })).toBeFocused();
  await page.screenshot({ path: info.outputPath("04-page-toast.png") });
  expect(new Set(frames.map(frame => frame.id)).size).toBe(1);
  expect(frames.every((frame, index) => index === 0 || frame.remaining <= frames[index - 1].remaining)).toBe(true);
  // Preserve dialog clearance assertions; the page uses the owner-approved
  // fixed overlay policy and may transiently cover ordinary scrolling content.
  expect(frames.slice(0, 3).every(frame => frame.closest >= 8)).toBe(true);
  expect(frames[3].anchor).toBe("page-top");
  await writeFile(info.outputPath("toast-transfer.json"), JSON.stringify(frames, null, 2));
});

test("H016-T01: narrow drawer keeps its fixed toast, footer, close and last body action usable", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 420 });
  await openFixture(page);
  await page.getByRole("button", { name: "باز کردن دراور", exact: true }).click();
  const drawer = page.getByTestId("feedback-drawer");
  await drawer.getByRole("button", { name: "ارسال اقدام دراور" }).click();
  const message = "اقدام بافتی دراور";
  const toast = notice(page, message);
  await expect(toast.locator("xpath=ancestor::*[@data-anchor][1]")).toHaveAttribute("data-anchor", "dialog-safe");
  const body = drawer.locator(".ds-dialog-body");
  const footer = drawer.getByRole("button", { name: "اقدام ثابت پایین" });
  const last = drawer.getByRole("button", { name: "آخرین اقدام بدنه" });
  const initial = await placement(page, message);
  const samples = [];
  for (const fraction of [0, .5, 1]) {
    const scroll = await body.evaluate((node, value) => {
      node.scrollTop = (node.scrollHeight - node.clientHeight) * value;
      return node.scrollTop;
    }, fraction);
    const sample = await placement(page, message);
    expect(sample.id).toBe(initial.id);
    expect(sample.bounds.top).toBeCloseTo(initial.bounds.top, 0);
    expect(sample.bounds.left).toBeCloseTo(initial.bounds.left, 0);
    expect(sample.bounds.bottom).toBeLessThan((await footer.boundingBox())!.y);
    samples.push({ scroll, x: sample.bounds.left, y: sample.bounds.top, id: sample.id });
  }
  expect(samples[0].scroll).toBeLessThan(samples[1].scroll);
  expect(samples[1].scroll).toBeLessThan(samples[2].scroll);
  await last.click();
  await expect(page.locator("output")).toHaveText("انتهای بدنه");
  await expect(last).toBeFocused();
  await toast.getByRole("button", { name: "اقدام دراور" }).click();
  await expect(page.locator("output")).toHaveText("دراور");
  await expect(toast).toHaveCount(0);
  await footer.click();
  await expect(page.locator("output")).toHaveText("پایان");
  await drawer.getByRole("button", { name: "بستن", exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await writeFile(info.outputPath("h016-narrow-drawer-scroll.json"), JSON.stringify(samples, null, 2));
});

test("UX73-X02: close before result, defer for new drawer, reject an old scope and distinguish uncertainty", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  await openFixture(page);
  const open = () => page.getByRole("button", { name: "باز کردن دراور", exact: true }).click();
  const drawer = page.getByTestId("feedback-drawer");
  await open();
  await drawer.getByRole("button", {name:"ارسال و بستن دراور"}).click();
  await expect(notice(page, "نتیجهٔ قطعی دراور ثبت شد")).toHaveCount(0);
  // Start drawer B in the same evaluation as the old response, as two independent native events.
  await page.evaluate(() => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>("main button")];
    buttons.find(button => button.textContent === "باز کردن دراور دوم")?.click();
    buttons.find(button => button.textContent === "آزاد کردن پاسخ")?.click();
  });
  await expect(drawer.getByRole("heading")).toHaveText("دراور دوم");
  await expect(drawer.getByTestId("toast-item")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(notice(page, "نتیجهٔ قطعی دراور ثبت شد")).toBeVisible();
  await open();
  await drawer.getByRole("button", { name: "رد درخواست پس از بستن" }).click();
  await page.getByRole("button", { name: "آزاد کردن پاسخ", exact: true }).click();
  await expect(notice(page, "عملیات انجام نشد")).toBeVisible();
  await open();
  await drawer.getByRole("button", { name: "نتیجه نامشخص پس از بستن" }).click();
  await page.getByRole("button", { name: "آزاد کردن پاسخ", exact: true }).click();
  await expect(notice(page, "نتیجهٔ عملیات تأیید نشد")).toContainText("پیش از ثبت دوباره");
  await open();
  await drawer.getByRole("button", { name: "ارسال و بستن دراور" }).click();
  await page.getByRole("button", { name: "تغییر محدوده و آزاد کردن پاسخ" }).click();
  await expect(page.getByTestId("toast-item")).toHaveCount(0);
});

test("UX73-X03: suspend a page Undo under a modal stack and discard it on navigation", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  await openFixture(page);
  await page.getByRole("button", { name: "آزمایش بازگردانی صفحه" }).click();
  await page.mouse.move(1, 1);
  const message = "فیلتر آزمایشی پاک شد";
  const first = await placement(page, message);
  const opener = page.getByRole("button", { name: "باز کردن دراور", exact: true });
  await opener.click();
  const drawer = page.getByTestId("feedback-drawer");
  await drawer.getByRole("button", { name: "باز کردن پنجره" }).click();
  await expect(notice(page, message)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "بازگردانی آزمایشی" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(notice(page, message)).toHaveCount(0);
  await page.keyboard.press("Escape");
  const restored = await placement(page, message);
  expect(restored.id).toBe(first.id);
  expect(restored.remaining).toBeLessThanOrEqual(first.remaining);
  expect(restored.remaining).toBeGreaterThan(first.remaining - 1000);

  const progress = notice(page, message).getByTestId("toast-progress");
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const hidden = await progress.getAttribute("data-remaining-ms");
  await page.waitForFunction(() => new Promise(resolve => setTimeout(() => resolve(true), 220)));
  await expect(progress).toHaveAttribute("data-remaining-ms", hidden!);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
  });

  await page.getByRole("button", { name: "تغییر مسیر" }).click();
  await expect(notice(page, message)).toHaveCount(0);
  await expect(page.getByTestId("feedback-background").locator("output")).toBeEmpty();
});
