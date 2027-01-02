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
          const windowWithSettingsPressedAt = window as unknown as {
            settingsPressedAt?: number;
          };
          windowWithSettingsPressedAt.settingsPressedAt = performance.now();
        },
        { capture: true },
      );
    });
    await page.getByRole('button', { name: 'Open settings' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    const shownAt = await page.evaluate(() => performance.now());
    const pressedAt = await page.evaluate(
      () =>
        (window as unknown as { settingsPressedAt?: number })
          .settingsPressedAt as number,
    );
    expect(shownAt - pressedAt).toBeLessThan(200);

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
      actionId: 'project-settings-acme',
      pjcode: 'acme',
      maximumPreparingIssuesCount: 8,
    });
  } finally {
    await page.context().setOffline(false);
    harness.restoreNetwork();
    await harness.stop();
  }
});
