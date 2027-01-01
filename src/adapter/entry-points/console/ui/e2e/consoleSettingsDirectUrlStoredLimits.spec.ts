import { expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

test('shows the stored limit in settings when the settings URL is opened directly', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appRootUrl);
    await expect(page.locator('.console-tab')).not.toHaveCount(0);
    await page.evaluate(() =>
      localStorage.setItem(
        'console-project-settings',
        JSON.stringify({ acme: 3 }),
      ),
    );

    await page.goto('about:blank');
    await page.goto(`${harness.appRootUrl}#settings`);

    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(
      page.getByLabel('Maximum preparing issues count for acme'),
    ).toHaveValue('3');
  } finally {
    await harness.stop();
  }
});
