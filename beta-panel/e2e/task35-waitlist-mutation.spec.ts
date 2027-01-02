/**
 * Task 35 — waitlist create mutation persists after reload.
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, requireCreds } from "./helpers";
import { bff } from "./ops-helpers";

test.describe.configure({ mode: "serial" });

test("Task 35: waitlist create then reload keeps OPEN entry", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  // Discover a real patient name via BFF (avoids guessing demo seed glyphs).
  const patientProbe = await page.evaluate(async () => {
    const res = await fetch("/api/v1/patients?q=%D8%B3%D8%A7&limit=5", { credentials: "same-origin" });
    if (!res.ok) return null;
    const body = (await res.json()) as { items?: Array<{ first_name?: string; last_name?: string }> };
    const hit = body.items?.[0];
    if (!hit?.first_name || hit.first_name.length < 2) return null;
    return { q: hit.first_name.slice(0, 2), label: `${hit.first_name} ${hit.last_name ?? ""}`.trim() };
  });
  expect(patientProbe?.q?.length).toBeGreaterThanOrEqual(2);

  await page.goto("/waitlist?status=OPEN");
  await expect(page.getByTestId("waitlist-page")).toBeVisible({ timeout: 30_000 });

  const toggle = page.getByTestId("waitlist-toggle-create");
  await expect(toggle).toBeVisible();

  await toggle.click();
  await expect(page.getByTestId("waitlist-create-form")).toBeVisible();

  await page.getByTestId("waitlist-patient-search").fill(patientProbe.q);
  await expect
    .poll(async () => {
      return page.evaluate(async (q) => {
        const res = await fetch(`/api/v1/patients?q=${encodeURIComponent(q)}&limit=5`, {
          credentials: "same-origin",
        });
        if (!res.ok) return 0;
        const body = (await res.json()) as { items?: unknown[] };
        return body.items?.length ?? 0;
      }, patientProbe.q);
    })
    .toBeGreaterThan(0);

  const patientInput = page.getByTestId("waitlist-patient-select-input");
  await patientInput.click();
  const patientOpt = page.getByTestId("waitlist-patient-select-list").locator("[role='option']").first();
  await expect(patientOpt).toBeVisible({ timeout: 20_000 });
  await patientOpt.click();

  const serviceInput = page.getByTestId("waitlist-service-select-input");
  await serviceInput.click();
  const serviceOpt = page.getByTestId("waitlist-service-select-list").locator("[role='option']").first();
  await expect(serviceOpt).toBeVisible({ timeout: 20_000 });
  await serviceOpt.click();

  const marker = `E2E-WL-${Date.now()}`;
  await page.getByTestId("waitlist-notes").fill(marker);

  // Invalid typed optional dates must not silently become "no preference".
  await page.getByTestId("waitlist-preferred-date").fill("1405/13/01");
  await page.getByTestId("waitlist-create-submit").click();
  await expect(page.getByTestId("waitlist-action-error")).toContainText("تاریخ");
  await expect(page.getByTestId("waitlist-create-form")).toBeVisible();
  await page.getByTestId("waitlist-preferred-date").fill("");

  // The actual server commits, but the client loses the first success response.
  // Retry must send the same key and receive the same committed entry.
  const createRoute = "**/api/v1/waitlist/entries";
  let originalKey = "";
  let originalId = "";
  await page.route(createRoute, async route => {
    if (route.request().method() !== "POST") { await route.continue(); return; }
    originalKey = route.request().headers()["idempotency-key"] ?? "";
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    originalId = (await response.json()).id;
    await route.fulfill({ status: 503, json: { error: "internal_error" } });
  });
  await page.getByTestId("waitlist-create-submit").click();
  await expect(page.getByTestId("waitlist-action-error")).toBeVisible();
  await expect(page.getByTestId("waitlist-create-form")).toBeVisible();
  expect(originalId).toBeTruthy();
  expect(originalKey).toBeTruthy();
  await page.unroute(createRoute);
  const retryResponse = page.waitForResponse(response => response.request().method() === "POST" &&
    new URL(response.url()).pathname === "/api/v1/waitlist/entries");
  await page.getByTestId("waitlist-create-submit").click();
  const replay = await retryResponse;
  expect(replay.ok()).toBe(true);
  expect(replay.request().headers()["idempotency-key"]).toBe(originalKey);
  expect(await replay.json()).toMatchObject({ id: originalId, replayed: true });

  await expect(page.getByTestId("waitlist-action-msg").or(page.getByTestId("waitlist-action-error"))).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByTestId("waitlist-action-msg")).toBeVisible();
  await expect(page.getByTestId("waitlist-action-error")).toHaveCount(0);

  await page.reload();
  await page.goto("/waitlist?status=OPEN");
  await expect(page.getByTestId("waitlist-page")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("waitlist-search").fill(marker);
  const hit = page.getByTestId("waitlist-item").filter({ hasText: marker });
  await expect(hit).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByTestId("waitlist-total")).toContainText("1");
  const result = await bff(page, "GET", `/api/v1/waitlist/entries?q=${encodeURIComponent(marker)}&limit=1`);
  expect(result.status).toBe(200);
  expect(result.body?.total).toBe(1);
  expect(result.body?.status_counts).toMatchObject({OPEN: 1, CONTACTED: 0, EXPIRED: 0, CANCELLED: 0, CONVERTED: 0});
  await expect(page.getByTestId("waitlist-summary-OPEN")).toContainText("1");
  const created = (result.body?.items as Array<{ id: string; patient_id: string; service_id: string; aggregate_version: number }>)[0];
  expect(created?.id).toBeTruthy();

  // Invalid half-window must not silently create an entry.
  const invalid = await bff(page, "POST", "/api/v1/waitlist/entries", { body: {
    patient_id: created.patient_id, service_id: created.service_id,
    preferred_start_utc: "2027-01-01T09:00:00Z",
  } });
  expect(invalid.status).toBe(400);
  expect(invalid.body?.error).toBe("invalid_time_range");

  // Persisted OPEN -> CONTACTED -> OPEN -> EXPIRED; terminal cannot be reopened.
  await hit.getByTestId("waitlist-contact").click();
  await expect(page.getByTestId("waitlist-action-msg")).toContainText("تماس");
  await page.getByTestId("waitlist-status-filter").getByRole("button").click();
  await page.getByTestId("waitlist-status-filter-panel").getByRole("option", {name: "تماس گرفته‌شده"}).click();
  await expect(hit).toBeVisible();
  await hit.getByTestId("waitlist-reopen").click();
  await expect(page.getByTestId("waitlist-action-msg")).toContainText("باز");
  await page.getByTestId("waitlist-summary-OPEN").click();
  await expect(hit).toBeVisible();
  await hit.getByTestId("waitlist-expire").click();
  await page.getByTestId("waitlist-confirm-terminal-cancel").click();
  await expect(hit).toBeVisible();
  await hit.getByTestId("waitlist-expire").click();
  await page.getByTestId("waitlist-confirm-terminal-confirm").click();
  await expect(page.getByTestId("waitlist-action-msg")).toContainText("منقضی");
  await page.getByTestId("waitlist-summary-EXPIRED").click();
  await expect(hit).toBeVisible();
  await expect(hit.getByTestId("waitlist-reopen")).toHaveCount(0);
  await expect(hit.getByTestId("waitlist-cancel")).toHaveCount(0);
  await expect(hit.getByTestId("waitlist-book-desk")).toHaveCount(0);
  const expired = await bff(page, "GET", `/api/v1/waitlist/entries?q=${encodeURIComponent(marker)}&status=EXPIRED`);
  expect(expired.status).toBe(200);
  const terminal = (expired.body?.items as Array<{ id: string; aggregate_version: number }>)[0];
  expect(terminal.id).toBe(created.id);
  const rejected = await bff(page, "PATCH", `/api/v1/waitlist/entries/${terminal.id}`, {
    body: { status: "OPEN", expected_version: terminal.aggregate_version },
  });
  expect([404, 409]).toContain(rejected.status);
  await page.reload();
  await expect(hit).toBeVisible();
  await expect(hit.getByTestId("waitlist-reopen")).toHaveCount(0);
});
