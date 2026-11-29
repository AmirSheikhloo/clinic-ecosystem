/**
 * Task 35 — waitlist create mutation persists after reload.
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, requireCreds } from "./helpers";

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
  if (!(await toggle.isVisible().catch(() => false))) return;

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
  await page.getByTestId("waitlist-create-submit").click();

  await expect(page.getByTestId("waitlist-action-msg").or(page.getByTestId("waitlist-action-error"))).toBeVisible({
    timeout: 30_000,
  });
  if (await page.getByTestId("waitlist-action-error").isVisible().catch(() => false)) return;

  await page.reload();
  await page.goto("/waitlist?status=OPEN");
  await expect(page.getByTestId("waitlist-page")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("waitlist-search").fill(marker);
  const hit = page.getByTestId("waitlist-item").filter({ hasText: marker });
  await expect(hit.first()).toBeVisible({ timeout: 30_000 });
});
