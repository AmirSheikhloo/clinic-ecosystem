import { expect, test } from "@playwright/test";
import { bff, loginAs, receptionistCreds } from "./ops-helpers";

test("a transient session recheck failure is retryable and does not clear the session", async ({ page }) => {
  await loginAs(page, receptionistCreds());
  const actual = await bff(page, "GET", "/api/auth/me");
  expect(actual.status).toBe(200);
  expect(Date.parse(String(actual.body?.access_expires_at_utc))).toBeGreaterThan(Date.now());
  expect(actual.body).not.toHaveProperty("access_token");
  const expire = Date.now() + 25_000;
  let rechecks = 0;
  await page.route("**/api/auth/me", async (route) => {
    if (rechecks++ === 0) {
      await route.fulfill({ status: 503, json: { error: "upstream_unavailable" } });
    } else {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), access_expires_at_utc: new Date(expire).toISOString() } });
    }
  });
  await page.reload();
  const retry = page.getByTestId("session-recheck");
  await expect(retry).toBeVisible();
  await expect(page).not.toHaveURL(/\/login/);
  const session = (await page.context().cookies()).find((cookie) => cookie.name === "ce_beta_session");
  expect(session?.httpOnly).toBe(true);
  await retry.getByRole("button", { name: "بررسی دوباره" }).click();
  await expect(retry).toBeHidden();
  await expect(page.getByTestId("toast-item").filter({ hasText: "زمان ورود رو به پایان است" })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("session-expiry-warning.png") });
});
