import { expect, test } from "@playwright/test";
import { bff, loginAs, receptionistCreds } from "./ops-helpers";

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

  const logout = await bff(page, "POST", "/api/auth/logout");
  expect(logout.status).toBe(200);
  await other.reload();
  await expect(other).toHaveURL(/\/login/);
  expect((await context.cookies()).some(({ name }) => name === "ce_beta_refresh")).toBe(false);
});
