import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { credsFromEnv, loginAs } from "./ops-helpers";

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
      const progress = row.querySelector("progress");
      return { values, displayed: cells.at(-1)?.textContent?.trim(), direction: progress ? getComputedStyle(progress).direction : null,
        height: progress?.getBoundingClientRect().height ?? null, borderRadius: progress ? getComputedStyle(progress).borderRadius : null,
        numerator: progress?.value ?? null, denominator: progress?.max ?? null };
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
