import { expect, test } from "@playwright/test";
import { loginAs, receptionistCreds } from "./ops-helpers";

test("the appointment drawer fills and scrolls inside short viewports", async ({ page }) => {
  await loginAs(page, receptionistCreds());
  await page.goto("/appointments?view=list");
  const opener = page.getByTestId("appointment-open").first();
  await opener.click();
  const panel = page.getByTestId("appointment-dialog");
  await expect(panel).toBeVisible();
  for (const height of [420, 580, 850]) {
    await page.setViewportSize({ width: 900, height });
    const body = panel.locator(".ds-dialog-body");
    const header = panel.locator(".ds-dialog-head");
    await expect.poll(async () => Math.round((await panel.boundingBox())!.height)).toBe(height);
    const overlay = await panel.locator("..").boundingBox();
    expect(overlay?.height).toBe(height);
    expect(overlay?.y).toBe(0);
    const headY = (await header.boundingBox())?.y;
    const bgY = await page.evaluate(() => window.scrollY);
    const last = body.getByRole("button").filter({ visible: true }).last();
    await expect(last).toBeEnabled();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await last.click({ trial: true });
    expect((await header.boundingBox())?.y).toBe(headY);
    expect(await page.evaluate(() => window.scrollY)).toBe(bgY);
    if (height === 420) await page.screenshot({path: test.info().outputPath("drawer-last-action.png")});
    await body.evaluate(node => node.scrollTo({top: 0, behavior: "instant"}));
    if (height === 580) await page.screenshot({path: test.info().outputPath("drawer-before-scroll.png")});
  }
  await expect(page.locator("html")).toHaveAttribute("data-scroll-locked", "true");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(opener).toBeFocused();
  await expect(page.locator("html")).not.toHaveAttribute("data-scroll-locked", "true");
});

test("the last drawer control still works with 125 percent page layout zoom", async ({ page }, info) => {
  await page.setViewportSize({ width: 1024, height: 580 });
  await loginAs(page, receptionistCreds());
  await page.goto("/appointments?view=list");
  await page.evaluate(() => { document.documentElement.style.zoom = "1.25"; });
  await page.getByTestId("appointment-open").first().click();
  const drawer = page.getByTestId("appointment-dialog");
  const notes = drawer.getByTestId("appointment-notes-toggle");
  await notes.scrollIntoViewIfNeeded();
  await expect(notes).toBeInViewport();
  await notes.click();
  await expect(notes).toHaveAttribute("aria-expanded", "true");
  await page.screenshot({ path: info.outputPath("drawer-layout-zoom-125.png") });
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
});
