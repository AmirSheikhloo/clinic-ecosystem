import { expect, test } from "@playwright/test";
import { bff, credsFromEnv, loginAs, receptionistCreds } from "./ops-helpers";

test.skip(process.env.CLINIC_E2E_STAFF_SESSIONS !== "1", "Requires the isolated RS256 session profile.");

test("shift session renews across tabs, preserves idle expiry, rejects CSRF, and logs out", async ({ page, context }) => {
  await loginAs(page, receptionistCreds());
  const first = await bff(page, "GET", "/api/auth/me");
  expect(first.status).toBe(200);
  expect(first.body).toHaveProperty("idle_expires_at_utc");
  const refresh = (await context.cookies()).find(({ name }) => name === "ce_beta_refresh");
  expect(refresh?.httpOnly).toBe(true);
  expect(refresh?.sameSite).toBe("Strict");
  expect(await page.evaluate(() => document.cookie.includes("ce_beta_refresh="))).toBe(false);
  const blocked = await bff(page, "POST", "/api/auth/session/refresh", { csrf: false });
  expect(blocked.status).toBe(403);

  const other = await context.newPage();
  await other.goto("/dashboard");
  await expect(other.getByTestId("app-sidebar")).toBeVisible();

  for (let step = 0; step < 3; step++) {
    await context.clearCookies({ name: "ce_beta_session" });
    await Promise.all([page.reload(), other.reload()]);
    await expect(page.getByTestId("app-sidebar")).toBeVisible();
    await expect(other.getByTestId("app-sidebar")).toBeVisible();
    const renewed = await bff(page, "GET", "/api/auth/me");
    expect(renewed.status).toBe(200);
    expect(renewed.body?.idle_expires_at_utc).toBe(first.body?.idle_expires_at_utc);
    expect(renewed.body?.absolute_expires_at_utc).toBe(first.body?.absolute_expires_at_utc);
  }
  expect((await context.cookies()).find(({ name }) => name === "ce_beta_refresh")?.value).not.toBe(refresh?.value);

  await page.getByTestId("logout-button").click();
  await expect(other).toHaveURL(/\/login/);
  expect((await context.cookies()).some(({ name }) => name === "ce_beta_refresh")).toBe(false);
});

test("warns before idle time and records intentional continuation", async ({ page }) => {
  await loginAs(page, receptionistCreds());
  const before = await bff(page, "GET", "/api/auth/me");
  const originalIdle = Date.parse(String(before.body?.idle_expires_at_utc));
  const deadline = new Date(Date.now() + 40_000).toISOString();
  await page.route("**/api/auth/me", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), idle_expires_at_utc: deadline } });
  }, { times: 1 });
  await page.reload();
  const notice = page.getByTestId("toast-item").filter({ hasText: "عدم فعالیت" });
  await expect(notice).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("staff-idle-warning.png") });
  await notice.getByRole("button", { name: "ادامه کار" }).click();
  await expect.poll(async () => {
    const current = await bff(page, "GET", "/api/auth/me");
    return Date.parse(String(current.body?.idle_expires_at_utc));
  }).toBeGreaterThan(originalIdle);
  await expect(page.getByTestId("app-sidebar")).toBeVisible();
});

test("an owner ends another account's sessions while the account remains active", async ({ page, browser }) => {
  const colleague = await browser.newContext();
  try {
    const staffPage = await colleague.newPage();
    const staff = receptionistCreds();
    await loginAs(staffPage, staff);
    await loginAs(page, credsFromEnv("OWNER"));
    await page.goto(`/access?tab=accounts&q=${encodeURIComponent(staff.login)}`);
    const row = page.getByTestId("account-row").filter({ hasText: staff.login });
    await row.getByTestId("account-revoke-sessions").click();
    const dialog = page.getByTestId("account-revoke-sessions-dialog");
    await dialog.getByRole("button", { name: "پایان نشست‌ها", exact: true }).click();
    await expect(page.getByText("نشست‌های فعال کاربر پایان یافتند")).toBeVisible();
    await staffPage.reload();
    await expect(staffPage).toHaveURL(/expired=session_revoked/);
    await loginAs(staffPage, staff);
  } finally {
    await colleague.close();
  }
});
