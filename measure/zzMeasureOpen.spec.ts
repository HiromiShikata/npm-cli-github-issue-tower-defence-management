import * as fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const MERMAID_BODY = ['```mermaid', 'graph TD;', '  A-->B;', '```'].join('\n');
const SLOW = 90_000;

test.use({ trace: 'off', video: 'off', screenshot: 'off' });

test('measures the time to see the diagram on a phone sized screen', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const harness = await startConsoleE2eHarness({ itemBody: MERMAID_BODY });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  try {
    for (const phase of ['first', 'again']) {
      const record: Record<string, unknown> = {
        side: process.env.MEASURE_SIDE,
        shard: Number(process.env.MEASURE_SHARD),
        pair: Number(process.env.MEASURE_BLOCK),
        order: process.env.MEASURE_ORDER,
        phase,
        outcome: 'fail',
      };
      const page = await context.newPage();
      try {
        const navigatedAt = Date.now();
        await page.goto(harness.appRootUrl, { timeout: SLOW });
        await page
          .locator('.console-tab', { hasText: 'Workflow Blocker' })
          .click({ timeout: SLOW });
        const row = page.locator('.console-item-row', { hasText: ITEM_TITLE });
        await row.waitFor({ timeout: SLOW });
        const openedAt = Date.now();
        await row.click({ timeout: SLOW });
        await expect(
          page.getByRole('button', { name: /^▸ Description$/ }),
        ).toBeVisible({ timeout: SLOW });
        await page
          .getByRole('button', { name: 'Description' })
          .click({ timeout: SLOW });
        const svg = page
          .frameLocator('iframe[title="Mermaid diagram"]')
          .first()
          .locator('svg');
        while (!(await svg.isVisible().catch(() => false))) {
          if (Date.now() - openedAt > SLOW) throw new Error('svg not visible');
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        record.ms = Date.now() - openedAt;
        record.fromNavigationMs = Date.now() - navigatedAt;
        record.outcome = 'pass';
        if (process.env.MEASURE_SHOT && phase === 'first') {
          await page
            .locator('iframe[title="Mermaid diagram"]')
            .first()
            .scrollIntoViewIfNeeded();
          await page.waitForTimeout(1_000);
          await page.screenshot({ path: process.env.MEASURE_SHOT });
        }
        await page.waitForTimeout(4_000);
      } catch (error) {
        record.error = String(error).slice(0, 600);
      } finally {
        fs.appendFileSync(
          String(process.env.MEASURE_OUT),
          `${JSON.stringify(record)}\n`,
        );
        await page.close();
      }
    }
  } finally {
    await context.close();
    await harness.stop();
  }
});
