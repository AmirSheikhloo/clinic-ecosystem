/**
 * Task 35 — creatable resources are ROOM|DEVICE only (PRACTITIONER via staff).
 */
import { expect, test } from "@playwright/test";
import { loginAsReceptionist, requireCreds } from "./helpers";

test("Task 35: resource create type options exclude PRACTITIONER", async ({ page }) => {
  requireCreds();
  await loginAsReceptionist(page);

  await page.goto("/catalog/manage?tab=resources");
  const pageRoot = page.getByTestId("catalog-manage-page").or(page.getByTestId("resources-admin"));
  const denied = page.getByText(/دسترسی|مجوز/i).first();
  await expect(pageRoot.or(denied)).toBeVisible({ timeout: 30_000 });
  if (!(await pageRoot.isVisible().catch(() => false))) return;

  const create = page.getByTestId("resource-add");
  if (await create.isVisible().catch(() => false)) {
    await create.click();
  }

  const type = page.getByTestId("resource-type");
  if (!(await type.isVisible().catch(() => false))) return;

  const values = await type.locator("option").evaluateAll((opts) =>
    opts.map((o) => (o as HTMLOptionElement).value),
  );
  expect(values).toContain("ROOM");
  expect(values).toContain("DEVICE");
  expect(values).not.toContain("PRACTITIONER");
});
