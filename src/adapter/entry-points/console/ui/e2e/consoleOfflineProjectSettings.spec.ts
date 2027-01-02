import { expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

test('opens and saves console settings offline, then delivers the value after reconnecting', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appRootUrl);
    await expect(page.locator('.console-tab')).not.toHaveCount(0);
    await page.context().setOffline(true);
    harness.cutNetwork();

    await page.evaluate(() => {
      document.addEventListener(
        'click',
        (event) => {
          const target = event.target;
          if (!(target instanceof Element)) return;
          if (!target.closest('[aria-label="Open settings"]')) return;
          (
            window as unknown as { settingsPressedAt?: number }
          ).settingsPressedAt = Date.now();
        },
        { capture: true },
      );
    });
    await page.getByRole('button', { name: 'Open settings' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    const openedAt = await page.evaluate<number>(
      () =>
        (window as unknown as { settingsPressedAt?: number })
          .settingsPressedAt ?? Number.NaN,
    );
    expect(Date.now() - openedAt).toBeLessThan(200);

    const projectInput = page.getByLabel(
      'Maximum preparing issues count for acme',
    );
    await projectInput.fill('8');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();

    harness.restoreNetwork();
    const projectSettingsResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/projectsettings',
    );
    await page.context().setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByRole('dialog')).toBeHidden();

    const response = await projectSettingsResponse;
    expect(response.request().postDataJSON()).toEqual({
      actionId: expect.stringMatching(/^project-settings-acme-/),
      pjcode: 'acme',
      maximumPreparingIssuesCount: 8,
      clientId: expect.any(String),
      sequence: expect.any(Number),
    });
  } finally {
    await page.context().setOffline(false);
    harness.restoreNetwork();
    await harness.stop();
  }
});
