import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { bff, credsFromEnv, loginAs, receptionistCreds } from "./ops-helpers";
import { tehranDayBoundsUtc, tehranTodayYmd } from "../lib/tehran";
import { P } from "../lib/permissions";

for (const width of [390, 1440]) {
  test(`operational dashboard card baselines and department ratios at ${width}px`, async ({ page }, info) => {
    await loginAs(page, credsFromEnv("OWNER"));
    await page.setViewportSize({ width, height: 810 });
    const cards = page.locator(".ds-operation-grid > .ds-operation-card");
    await expect(cards.first()).toBeVisible();
    await expect(page.getByTestId("dashboard-cashier-shifts")).toContainText("شیفت فعال");
    const lower = page.getByTestId("dashboard-role-details");
    const department = lower.getByTestId("dashboard-department-activity");
    await expect(department).toBeVisible();
    const alignment = await cards.evaluateAll(nodes => nodes.map(node => {
      const rect = node.getBoundingClientRect();
      const header = node.querySelector("h3")!.getBoundingClientRect();
      const value = node.querySelector(".ds-operation-value")!.getBoundingClientRect();
      const footer = node.querySelector("footer button, footer a")?.getBoundingClientRect();
      return { row: rect.y, height: rect.height, header: header.y - rect.y, value: value.y - rect.y,
        footer: footer ? footer.y - rect.y : null, buttonHeight: footer?.height ?? null };
    }));
    expect(alignment.length).toBeGreaterThanOrEqual(3);
    for (const card of alignment) {
      expect(card.header).toBeCloseTo(alignment[0].header, 1);
      expect(card.value).toBeCloseTo(alignment[0].value, 1);
      for (const peer of alignment.filter(item => item.row === card.row)) {
        expect(peer.height).toBeCloseTo(card.height, 0);
        if (peer.footer !== null && card.footer !== null) {
          expect(peer.footer).toBeCloseTo(card.footer, 0);
          expect(peer.buttonHeight).toBeCloseTo(card.buttonHeight!, 0);
        }
      }
    }
    const ratios = await department.locator("tbody tr").evaluateAll(rows => rows.map(row => {
      const cells = [...row.querySelectorAll("td")];
      const values = cells.slice(1, 5).map(cell => Number(cell.textContent?.replaceAll(",", "")));
      const progress = row.querySelector('[role="progressbar"]');
      return { values, displayed: cells.at(-1)?.textContent?.trim(), direction: progress ? getComputedStyle(progress).direction : null,
        height: progress?.getBoundingClientRect().height ?? null, borderRadius: progress ? getComputedStyle(progress).borderRadius : null,
        numerator: progress ? Number(progress.getAttribute("aria-valuenow")) : null, denominator: progress ? Number(progress.getAttribute("aria-valuemax")) : null,
        fillRadius: progress?.firstElementChild ? getComputedStyle(progress.firstElementChild).borderRadius : null,
        fillWidth: progress?.firstElementChild?.getBoundingClientRect().width ?? 0,
        trackWidth: progress?.getBoundingClientRect().width ?? 0 };
    }));
    for (const row of ratios) {
      const total = row.values.reduce((sum, value) => sum + value, 0);
      expect(row.denominator).toEqual(total || null);
      expect(row.displayed).toEqual(total ? `${Math.round(100 * row.values[1] / total)}%` : "—");
      if (!total) continue;
      expect(row.numerator).toEqual(row.values[1]);
      expect(row.height).toBeGreaterThanOrEqual(8);
      expect(row.height).toBeLessThanOrEqual(10);
      expect(row.direction).toBe("rtl");
      expect(row.borderRadius).not.toBe("0px");
      expect(row.fillRadius).toBe(row.borderRadius);
      expect(row.fillWidth / row.trackWidth).toBeCloseTo(row.values[1] / total, 2);
    }
    expect(ratios.some(row => row.denominator)).toBe(true);
    await expect(department.getByRole("progressbar").first()).toHaveAccessibleName(/انجام‌شده از/);
    await page.locator(".ds-operation-grid").scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`dashboard-cards-${width}.png`) });
    await department.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`department-progress-${width}.png`) });
    await writeFile(info.outputPath(`dashboard-geometry-${width}.json`), JSON.stringify({ alignment, ratios }, null, 2));
  });
}

test("a same-account department change clears old dashboard rows before the next response", async ({ browser, page }) => {
  const operator = { login: "desk.rehab", password: receptionistCreds().password };
  const owner = await browser.newPage();
  await loginAs(owner, credsFromEnv("OWNER"));
  const range = tehranDayBoundsUtc(tehranTodayYmd());
  const params = new URLSearchParams({ start_at_utc: range.start, end_at_utc: range.end });
  const overview = await bff(owner, "GET", `/api/v1/dashboard/summary?${params}`);
  const departments = (overview.body?.departments as { id: string; scheduled: number }[]).filter(row => row.scheduled > 0);
  expect(departments.length).toBeGreaterThanOrEqual(2);
  const accounts = await bff(owner, "GET", `/api/v1/access/accounts?q=${operator.login}`);
  const account = (accounts.body?.items as { login_identifier: string; account_id: string; roles: string[] }[])
    .find(row => row.login_identifier === operator.login)!;
  expect(account).toBeTruthy();
  const roles = await bff(owner, "GET", "/api/v1/access/roles");
  const original = (roles.body?.items as { role_code: string; role_id: string }[])
    .filter(row => account.roles.includes(row.role_code)).map(row => row.role_id);
  expect(original).toHaveLength(account.roles.length);
  const role = await bff(owner, "POST", "/api/v1/access/roles", { body: {
    role_code: "H09_DASHBOARD_SCOPE", role_name: "فهرست نوبت یک بخش", permissions: [P.appointmentsList],
  } });
  expect(role.status).toBe(201);
  const assignment = `/api/v1/access/accounts/${account.account_id}/roles`;
  const scopes = `/api/v1/access/roles/${role.body?.role_id}/permission-scopes`;
  const setDepartment = async (id: string) => {
    const current = await bff(owner, "GET", scopes);
    const revision = (current.body?.permissions as { revision: string }[])[0].revision;
    const changed = await bff(owner, "PUT", `${scopes}/${P.appointmentsList}`, {
      body: { expected_revision: revision, scopes: [{ scope_mode: "FILTER", department_id: id }] },
    });
    expect(changed.status).toBe(200);
  };

  let resume = () => {};
  const delayed = new Promise<void>(resolve => { resume = resolve; });
  let assigned = false;
  try {
    await setDepartment(departments[0].id);
    assigned = (await bff(owner, "PUT", assignment, { body: { role_ids: [role.body?.role_id] } })).status === 200;
    expect(assigned).toBe(true);
    await loginAs(page, operator);
    await page.goto("/dashboard");
    const rows = page.getByTestId("dashboard-row");
    await expect(rows.first()).toBeVisible();
    const oldIds = await rows.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-row-key")));
    const before = await bff(page, "GET", "/api/auth/me");

    await page.route("**/api/v1/dashboard/day?**", async route => {
      await delayed;
      await route.continue().catch(() => {});
    });
    await setDepartment(departments[1].id);
    const revalidated = page.waitForResponse(response => response.url().endsWith("/api/auth/me"));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const after = await (await revalidated).json();
    expect(after.account_id).toBe(before.body?.account_id);
    expect(after.permissions).toEqual(before.body?.permissions);
    expect(after.dashboard_scope_revision).not.toBe(before.body?.dashboard_scope_revision);
    await expect(rows).toHaveCount(0);
    await expect(page.getByTestId("schedule-skeleton-row")).toHaveCount(5);
    resume();
    await expect(rows.first()).toBeVisible();
    const currentIds = await rows.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-row-key")));
    expect(currentIds.some(id => oldIds.includes(id))).toBe(false);
  } finally {
    resume();
    if (assigned) expect((await bff(owner, "PUT", assignment, { body: { role_ids: original } })).status).toBe(200);
    await owner.close();
  }
});
