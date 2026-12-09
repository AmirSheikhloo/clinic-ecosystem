import { expect, test } from "@playwright/test";
import { bff, credsFromEnv, loginAs } from "./ops-helpers";

test("the patient-reported source updates the management count without a financial action", async ({ page }, info) => {
  await loginAs(page, credsFromEnv("OWNER"));
  const before = await bff(page, "GET", "/api/v1/ops/referrals/summary");
  expect(before.status).toBe(200);
  const registered = await bff(page, "POST", "/api/v1/patients", {
    body: { first_name: "آزاده", last_name: "نمونهٔ ارجاع", identity_type: "EXCEPTION" },
  });
  expect(registered.status).toBe(201);
  const patient = String(registered.body?.patient_profile_id);
  await page.goto(`/patients/${patient}`);
  const source = page.getByTestId("patient-referral-source");
  await source.getByRole("button", { name: "مشاهدهٔ منبع مراجعه" }).click();
  await source.getByTestId("referral-source-select").click();
  await page.getByRole("option", { name: "ارجاع از مرکز یا همکار درمانی" }).click();
  await source.getByRole("button", { name: "ذخیرهٔ منبع مراجعه" }).click();
  await expect(page.getByTestId("toast-item").getByText("منبع مراجعه ذخیره شد")).toBeVisible();
  await expect(source.getByTestId("referral-source-select")).toContainText("ارجاع از مرکز یا همکار درمانی");
  await page.screenshot({ path: info.outputPath("patient-referral-source.png"), animations: "disabled" });

  await page.goto("/patients");
  await page.getByRole("link", { name: "گزارش منابع مراجعه" }).click();
  const report = page.getByTestId("patient-referral-report");
  const row = report.getByRole("row", { name: /ارجاع از مرکز یا همکار درمانی/ });
  const previous = (before.body?.items as { source_code: string; patient_count: number }[])
    .find(item => item.source_code === "PROFESSIONAL_REFERRAL")?.patient_count ?? 0;
  await expect(row.getByRole("cell").last()).toHaveText(String(previous + 1));
  await page.screenshot({ path: info.outputPath("patient-referral-report.png"), animations: "disabled" });

  await page.goto(`/patients/${patient}`);
  await source.getByRole("button", { name: "مشاهدهٔ منبع مراجعه" }).click();
  await expect(source.getByTestId("referral-source-select")).toContainText("ارجاع از مرکز یا همکار درمانی");
  const concurrent = await bff(page, "PUT", `/api/v1/patients/${patient}/referral-source`, {
    body: { source_code: "SOCIAL", expected_version: 1 },
  });
  expect(concurrent.status).toBe(200);
  await source.getByTestId("referral-source-select").click();
  await page.getByRole("option", { name: "جستجو یا وب‌سایت" }).click();
  await source.getByRole("button", { name: "ذخیرهٔ منبع مراجعه" }).click();
  const stale = page.getByTestId("toast-item").filter({ hasText: "منبع مراجعه تغییر کرده است" });
  const announcement = page.locator(".ds-toast-host").getByRole("alert");
  await expect(stale).toBeVisible();
  await expect(stale).toHaveAttribute("data-toast-tone", "danger");
  await expect(announcement).toHaveAttribute("role", "alert");
  await expect(announcement).toHaveAttribute("aria-live", "assertive");
  await expect(announcement).toHaveText("منبع مراجعه تغییر کرده است. آخرین نسخه بارگذاری می‌شود.");
  const staleId = await stale.getAttribute("data-toast-id");
  await expect(stale.getByTestId("toast-progress")).toHaveCount(0);
  await expect(source.getByTestId("referral-source-select")).toContainText("شبکه‌های اجتماعی");
  const beforeNotices = await source.boundingBox();
  await source.getByTestId("referral-source-select").click();
  await page.getByRole("option", { name: "جستجو یا وب‌سایت" }).click();
  await source.getByRole("button", { name: "ذخیرهٔ منبع مراجعه" }).click();
  const success = page.getByTestId("toast-item").filter({ hasText: "منبع مراجعه ذخیره شد" });
  await expect(success).toBeVisible();
  await expect(stale).toBeVisible();
  await expect(stale).toHaveAttribute("data-toast-id", staleId!);
  const duringNotices = await source.boundingBox();
  expect(duringNotices?.y).toBe(beforeNotices?.y);
  await page.screenshot({ path: info.outputPath("persistent-and-success-toasts.png"), animations: "disabled" });
  await stale.getByRole("button", { name: "بستن اعلان" }).click();
  await expect(stale).toHaveCount(0);
});
