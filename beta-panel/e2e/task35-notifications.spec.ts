/**
 * Task 35 — notifications inbox via BFF allowlist + bell UI.
 */
import { expect, test } from "@playwright/test";
import { bff, credsFromEnv, loginAs, receptionistCreds } from "./ops-helpers";

test("Task 35: notifications list through BFF and bell panel", async ({ page }) => {
  await loginAs(page, receptionistCreds(), "receptionist");

  const api = await bff(page, "GET", "/api/v1/notifications?limit=10");
  expect(api.status).toBe(200);
  const body = api.body as {
    items: Array<{
      id: string;
      title: string;
      is_read?: boolean;
      notification_kind?: string;
      deep_link?: string | null;
    }>;
    unread_count?: number;
    total?: number;
  };
  expect(Array.isArray(body.items)).toBe(true);
  expect(typeof body.unread_count).toBe("number");
  if (body.items.length) {
    const first = body.items[0];
    expect(first.id).toBeTruthy();
    expect(first.title).toBeTruthy();
    expect(typeof first.is_read).toBe("boolean");
  }

  await page.goto("/dashboard");
  await expect(page.getByTestId("dashboard-page")).toBeVisible({ timeout: 45_000 });
  const bell = page.getByTestId("notification-bell");
  await expect(bell).toBeVisible();
  await bell.click();
  await expect(page.getByRole("dialog", { name: "مرکز اعلان‌ها" })).toBeVisible();
  if (body.items.length) {
    await expect(page.getByTestId("notification-item").first()).toBeVisible();
  } else {
    await expect(page.getByTestId("notifications-empty")).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "مرکز اعلان‌ها" })).toHaveCount(0);
});

test("Task 35: courses health reachable through BFF for owner", async ({ page }) => {
  await loginAs(page, credsFromEnv("OWNER"), "owner");
  const health = await bff(page, "GET", "/api/v1/courses/health/synthetic-reminders");
  expect([200, 409]).toContain(health.status);
  if (health.status === 200) {
    const body = health.body as {
      real_sms_enabled: boolean;
      real_bot_enabled: boolean;
      pending_jobs: number;
    };
    expect(body.real_sms_enabled).toBe(false);
    expect(body.real_bot_enabled).toBe(false);
    expect(typeof body.pending_jobs).toBe("number");
  }
});
