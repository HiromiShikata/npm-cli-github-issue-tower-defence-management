import { expect, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const SUBMIT_BODY = 'pending submit survives a direct detail URL';

test('a pending submit remains visible after reload and direct detail navigation and is sent once after reconnecting', async ({
  page,
  context,
}) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appRootUrl);
    await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
    await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
    const detailUrl = page.url();

    await context.setOffline(true);
    await page.locator('.console-composer-input').fill(SUBMIT_BODY);
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(page.locator('.console-offline-bar')).toContainText(
      '1 queued',
    );

    await page.reload();
    await expect(page.locator('.console-offline-bar')).toContainText(
      '1 queued',
    );

    await page.goto(detailUrl);
    await expect(page.locator('.console-offline-bar')).toContainText(
      '1 queued',
    );

    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect
      .poll(
        () =>
          harness.commentCalls.filter((call) =>
            call.body.startsWith(SUBMIT_BODY),
          ).length,
      )
      .toBe(1);
    await expect(page.locator('.console-offline-bar')).toHaveCount(0);
    expect(
      harness.commentCalls.filter((call) => call.body.startsWith(SUBMIT_BODY)),
    ).toHaveLength(1);
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
});
