import { expect, test } from "@playwright/test";
import { credsFromEnv, loginAs } from "./ops-helpers";
import { navLink } from "./helpers";

test("stage 1 national ID defaults, inline validation, responsive alignment and immediate query reset", async ({page})=>{
  await loginAs(page,credsFromEnv("MANAGER"),"manager");
  await page.goto("/desk");
  const field=page.getByTestId("patient-search-query");
  await expect(page.getByTestId("desk-search-national")).toHaveAttribute("aria-checked","true");
  await expect(page.getByTestId("digit-counter-badge-phone")).toHaveCount(0);
  await page.getByTestId("desk-search-phone").click();
  await field.fill("۰۹۱۲");
  await expect(field).toHaveValue("0912");
  await expect(page.getByTestId("digit-counter-badge-phone")).toHaveText("7");
  await field.press("Tab");
  await expect(page.getByTestId("patient-search-incomplete")).toBeVisible();
  await field.fill("1234567890123456");
  await expect(field).toHaveValue("12345678901");
  await expect(field).toHaveAttribute("aria-invalid","true");
  await page.getByTestId("desk-reset").click();
  await expect(field).toHaveValue("");
  await expect(page.getByTestId("desk-reset-confirm")).toHaveCount(0);
  await expect(page.getByTestId("digit-counter-badge-phone")).toHaveCount(0);
  const modes=page.getByTestId("desk-search-mode");
  const boxes=await modes.getByRole("radio").evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().width));
  expect(Math.max(...boxes)-Math.min(...boxes)).toBeLessThan(2);
  const modeBox=await modes.boundingBox();
  const fieldBox=await field.boundingBox();
  expect(modeBox!.x + modeBox!.width).toBeLessThanOrEqual(fieldBox!.x + 1);
  expect(Math.abs(modeBox!.y-fieldBox!.y)).toBeLessThan(3);
  const registerBox = await page.getByTestId("desk-open-registration").boundingBox();
  const headingBox = await page.getByTestId("desk-identification-heading").boundingBox();
  const outerBox = (await page.getByTestId("desk-search-bar").boundingBox())!;
  expect(Math.abs(outerBox.x - registerBox!.x)).toBeLessThan(2);
  expect(Math.abs(outerBox.x + outerBox.width - headingBox!.x - headingBox!.width)).toBeLessThan(2);
  await expect(page.getByTestId("desk-search-other")).toHaveText("سایر…");
  const searchBar = (await page.getByTestId("desk-search-bar").boundingBox())!;
  expect(Math.abs((modeBox!.y-searchBar.y)-(searchBar.y+searchBar.height-modeBox!.y-modeBox!.height))).toBeLessThan(2);
  const iconGeometry = await modes.getByRole("radio").evaluateAll(nodes => nodes.filter(node => node.querySelector(".ds-segment-icon")).map(node => {
    const button = node.getBoundingClientRect();
    const icon = node.querySelector(".ds-segment-icon")!.getBoundingClientRect();
    const label = node.querySelector(".ds-segment-label")!.getBoundingClientRect();
    return {
      rtl: icon.left >= label.right,
      gap: icon.left - label.right,
      centerX: Math.abs((label.left+icon.right)/2-(button.left+button.right)/2),
      centerY: Math.abs((icon.top+icon.bottom)/2-(button.top+button.bottom)/2)
    };
  }));
  for (const geometry of iconGeometry) {
    expect(geometry.rtl).toBe(true);
    expect(Math.abs(geometry.gap-6)).toBeLessThan(1);
    expect(geometry.centerX).toBeLessThan(1);
    expect(geometry.centerY).toBeLessThan(1);
  }
  const card=page.getByTestId("desk-stage-patient");
  const before=(await card.boundingBox())!.height;
  await page.getByTestId("desk-search-name").click();
  expect(Math.abs((await card.boundingBox())!.height-before)).toBeLessThan(2);
  await expect(page.getByTestId("desk-search-name")).toHaveCSS("cursor","pointer");
  await page.getByTestId("desk-search-phone").click();
  await field.fill("021");
  await expect(field).toHaveAttribute("aria-invalid","true");
  await expect(page.getByTestId("patient-search-incomplete")).toContainText("09");
});

test("stage 1 preserves synthetic registration draft across sidebar navigation and confirms real discard",async({page})=>{
  await loginAs(page,credsFromEnv("MANAGER"),"manager");
  await page.goto("/desk");
  await page.getByTestId("desk-search-other").click();
  await page.getByTestId("patient-first-name").fill("آزمایشی");
  await page.getByTestId("patient-last-name").fill("پیش نویس");
  await page.getByTestId("patient-phone").fill("09123456789");
  await page.getByTestId("desk-gender-female").click();
  await expect(page.getByTestId("patient-birth-date")).toHaveCount(0);
  await page.getByTestId("desk-add-birth").click();
  await page.getByTestId("patient-birth-date-open").click();
  await page.getByTestId("patient-birth-date-year").getByRole("button").click();
  await page.getByTestId("patient-birth-date-year-panel").getByRole("textbox").fill("1356");
  await page.getByTestId("patient-birth-date-year-panel").getByRole("option",{name:"1356",exact:true}).click();
  await expect(page.getByTestId("patient-birth-date-picker").locator(".desk-month-title")).toContainText("1356");
  await page.keyboard.press("Escape");
  await page.getByTestId("patient-birth-date").fill("1356/01/02");
  await navLink(page,"داشبورد").click();
  await expect(page.getByTestId("dashboard-page")).toBeVisible();
  await navLink(page,"میز پذیرش").click();
  await expect(page.getByTestId("patient-first-name")).toHaveValue("آزمایشی");
  await expect(page.getByTestId("patient-birth-date")).toHaveValue("1356/01/02");
  await page.getByTestId("desk-reset").click();
  await expect(page.getByTestId("desk-reset-confirm")).toBeVisible();
  await page.getByTestId("desk-reset-confirm-cancel").click();
  await expect(page.getByTestId("patient-first-name")).toHaveValue("آزمایشی");
  await page.getByTestId("desk-reset").click();
  await page.getByTestId("desk-reset-confirm-confirm").click();
  await expect(page.getByTestId("patient-first-name")).toHaveCount(0);
  await expect(page.getByTestId("desk-search-national")).toHaveAttribute("aria-checked","true");
});

test("other identities use bounded FIDA and passport inputs with inline errors",async({page})=>{
  await loginAs(page,credsFromEnv("MANAGER"),"manager");
  await page.goto("/desk");
  await page.getByTestId("desk-search-other").click();
  await expect(page.getByTestId("desk-registration-reveal")).toBeVisible();
  const identity=page.getByTestId("patient-national-id");
  await expect(identity).toHaveAttribute("maxlength","12");
  await expect(page.getByTestId("digit-counter-badge-fida")).toHaveCount(0);
  await identity.fill("۱۲۳۴");
  await expect(identity).toHaveValue("1234");
  await identity.press("Tab");
  await expect(identity).toHaveAttribute("aria-invalid","true");
  await identity.fill("1234567890123456");
  await expect(identity).toHaveValue("123456789012");
  await page.getByTestId("desk-identity-passport").click();
  await expect(identity).toHaveAttribute("maxlength","40");
  await identity.fill("AB|1234567");
  await expect(identity).toHaveAttribute("aria-invalid","true");
  await identity.fill("AB1234567");
  await expect(identity).toHaveValue("AB1234567");
  await expect(page.getByTestId("digit-counter-badge-passport")).toHaveText("9/40");
  await expect(page.getByTestId("desk-identity-passport")).toHaveCSS("cursor","pointer");
});
