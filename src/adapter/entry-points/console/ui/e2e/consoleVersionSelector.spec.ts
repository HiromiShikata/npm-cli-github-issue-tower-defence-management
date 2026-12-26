import { expect, test } from '@playwright/test';
import {
  CONSOLE_E2E_PJCODE,
  startConsoleE2eHarness,
} from './consoleTestHarness';

test('a fresh V1 tab shows the selector and keeps its URL', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appUrl);
    await expect(
      page.getByRole('button', { name: 'Console version' }),
    ).toHaveText('V1');
    await expect(page.locator('.console-tab')).not.toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe(
      `/projects/${CONSOLE_E2E_PJCODE}/prs`,
    );
  } finally {
    await harness.stop();
  }
});

test('the selector remains visible and clickable at supported viewport widths', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    for (const viewport of [
      { width: 360, height: 850 },
      { width: 411, height: 850 },
      { width: 412, height: 850 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto(harness.appUrl);
      const selectorButton = page.getByRole('button', {
        name: 'Console version',
      });
      await expect(selectorButton).toBeVisible();
      await expect(selectorButton).toBeEnabled();
      await selectorButton.click();
      await expect(
        page.getByRole('menuitemradio', { name: 'V1' }),
      ).toBeVisible();
      await page.keyboard.press('Escape');
    }
  } finally {
    await harness.stop();
  }
});

test('choosing V2 stores the preference and navigates to the same tab', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appUrl);
    await Promise.all([
      page.waitForURL(`**/v2/projects/${CONSOLE_E2E_PJCODE}/prs**`),
      page
        .getByRole('button', { name: 'Console version' })
        .click()
        .then(() => page.getByRole('menuitemradio', { name: 'V2' }).click()),
    ]);
    expect(new URL(page.url()).pathname).toBe(
      `/v2/projects/${CONSOLE_E2E_PJCODE}/prs`,
    );
    expect(
      await page.evaluate(() => localStorage.getItem('tdpm-console-version')),
    ).toBe('v2');
  } finally {
    await harness.stop();
  }
});

test('a stored V2 preference redirects a direct V1 tab open', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.addInitScript(() =>
      localStorage.setItem('tdpm-console-version', 'v2'),
    );
    await page.goto(`${harness.appUrl.split('?')[0]}`);
    await page.waitForURL(`**/v2/projects/${CONSOLE_E2E_PJCODE}/prs**`);
  } finally {
    await harness.stop();
  }
});

test('a stored V2 preference still attempts the redirect while offline', async ({
  page,
  context,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appUrl);
    await page.waitForFunction(
      () => navigator.serviceWorker.controller !== null,
    );
    await context.setOffline(true);
    await page.evaluate(() =>
      localStorage.setItem('tdpm-console-version', 'v2'),
    );
    const redirectRequest = page.waitForRequest((request) => {
      return (
        new URL(request.url()).pathname ===
        `/v2/projects/${CONSOLE_E2E_PJCODE}/prs`
      );
    });
    await page.reload({ waitUntil: 'commit' }).catch(() => undefined);
    const request = await redirectRequest;
    expect(new URL(request.url()).pathname).toBe(
      `/v2/projects/${CONSOLE_E2E_PJCODE}/prs`,
    );
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
});

test('a stored V2 preference redirects a direct root open', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.addInitScript(() =>
      localStorage.setItem('tdpm-console-version', 'v2'),
    );
    const rootUrl = new URL(harness.appRootUrl);
    rootUrl.pathname = '/';
    await page.goto(rootUrl.toString());
    await page.waitForURL((url) => url.pathname === '/v2/');
  } finally {
    await harness.stop();
  }
});

test('a stored V2 preference redirects a project-only open after V1 selects its tab', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.addInitScript(() =>
      localStorage.setItem('tdpm-console-version', 'v2'),
    );
    await page.goto(harness.appRootUrl);
    await page.waitForURL(
      new RegExp(`^.*/v2/projects/${CONSOLE_E2E_PJCODE}/[a-z-]+$`),
    );
    expect(new URL(page.url()).pathname).toMatch(
      new RegExp(`/v2/projects/${CONSOLE_E2E_PJCODE}/[a-z-]+$`),
    );
  } finally {
    await harness.stop();
  }
});
