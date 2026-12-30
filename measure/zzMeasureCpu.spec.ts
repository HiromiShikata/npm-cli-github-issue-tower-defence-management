import * as fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const MERMAID_BODY = ['```mermaid', 'graph TD;', '  A-->B;', '```'].join('\n');

const disableHttpCache = async (
  page: import('@playwright/test').Page,
): Promise<void> => {
  const session = await page.context().newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.setCacheDisabled', { cacheDisabled: true });
};

test('keeps the enlarged Mermaid diagram visible under CPU throttling offline', async ({
  page,
  context,
}, testInfo) => {
  const record: Record<string, unknown> = {
    side: process.env.MEASURE_SIDE,
    shard: Number(process.env.MEASURE_SHARD),
    block: Number(process.env.MEASURE_BLOCK),
    repeat: testInfo.repeatEachIndex,
    worker: testInfo.parallelIndex,
    stage: 'setup',
    outcome: 'fail',
  };
  const harness = await startConsoleE2eHarness({ commentBody: MERMAID_BODY });
  const session = await context.newCDPSession(page);
  try {
    await disableHttpCache(page);
    await page.goto(harness.appRootUrl);
    await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
    await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
    await expect(
      page
        .frameLocator('iframe[title="Mermaid diagram"]')
        .first()
        .locator('svg'),
    ).toBeVisible();

    await context.setOffline(true);
    await page.reload();
    await expect(
      page
        .frameLocator('iframe[title="Mermaid diagram"]')
        .first()
        .locator('svg'),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Enlarge diagram' }),
    ).toBeVisible();
    await session.send('Emulation.setCPUThrottlingRate', { rate: 8 });
    const clickedAt = Date.now();
    await page
      .getByRole('button', { name: 'Enlarge diagram' })
      .dispatchEvent('click');

    const dialog = page.getByRole('dialog', { name: 'Enlarged diagram' });
    const dialogSvg = dialog
      .frameLocator('iframe[title="Mermaid diagram"]')
      .locator('svg');
    record.stage = 'enlarged';
    const waitStartedAt = Date.now();
    record.dispatchMs = waitStartedAt - clickedAt;
    const seen = (async () => {
      while (Date.now() - waitStartedAt < 25_000) {
        if (await dialogSvg.isVisible().catch(() => false)) {
          record.seenMs = Date.now() - waitStartedAt;
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    })();
    try {
      await expect(
        dialog.frameLocator('iframe[title="Mermaid diagram"]').locator('svg'),
      ).toBeVisible();
      record.outcome = 'pass';
      record.expectMs = Date.now() - waitStartedAt;
    } finally {
      await seen;
    }
  } catch (error) {
    record.error = String(error).slice(0, 600);
    throw error;
  } finally {
    fs.appendFileSync(
      String(process.env.MEASURE_OUT),
      `${JSON.stringify(record)}\n`,
    );
    await session.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await context.setOffline(false);
    await harness.stop();
  }
});
