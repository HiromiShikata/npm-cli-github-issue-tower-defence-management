import { expect, test } from '@playwright/test';
import { CONSOLE_VERSION_STORAGE_KEY } from '../src/features/console/lib/consoleVersionPreference';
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
      { width: 360, height: 850, selectorInBottomRow: true },
      { width: 411, height: 850, selectorInBottomRow: true },
      { width: 412, height: 850, selectorInBottomRow: true },
      { width: 1280, height: 800, selectorInBottomRow: false },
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

test('the selector does not overlap top row status text at narrow viewport widths', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    for (const viewport of [
      { width: 360, height: 850 },
      { width: 412, height: 850 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto(harness.appUrl);

      const topRow = page.locator('.console-tabbar-top');
      const tabRow = page.locator('.console-tabbar-tabrow');
      const selector = page.locator('.console-tab-version-selector');
      const statusElements = topRow.locator('.console-tab-geninfo');
      await expect(topRow).toBeVisible();
      await expect(selector).toBeVisible();
      await expect(statusElements).not.toHaveCount(0);

      const topRowBox = await topRow.boundingBox();
      const selectorBox = await selector.boundingBox();
      expect(topRowBox).not.toBeNull();
      expect(selectorBox).not.toBeNull();
      if (topRowBox === null || selectorBox === null) {
        throw new Error('Top row geometry is missing');
      }

      await expect(selector).toHaveCount(1);
      await expect(selector).toHaveClass(/console-tab-version-selector/);
      if (viewport.selectorInBottomRow) {
        await expect(selector.locator('xpath=..')).toHaveClass(
          /console-tab-version-slot/,
        );
      } else {
        await expect(selector.locator('xpath=..')).not.toHaveClass(
          /console-tab-version-slot/,
        );
        await expect(tabRow.locator('.console-tab-version-slot')).toHaveCount(
          0,
        );
      }
      const selectorRowBox = await tabRow.boundingBox();
      expect(selectorRowBox).not.toBeNull();
      if (selectorRowBox === null) {
        throw new Error('Tab row geometry is missing');
      }

      await topRow.evaluate((element) => {
        element.scrollLeft = element.scrollWidth;
      });
      const lastStatusBox = await statusElements.last().boundingBox();
      expect(lastStatusBox).not.toBeNull();
      if (lastStatusBox === null) {
        throw new Error('Last status geometry is missing');
      }
      expect(lastStatusBox.x).toBeGreaterThanOrEqual(topRowBox.x);
      expect(lastStatusBox.x + lastStatusBox.width).toBeLessThanOrEqual(
        topRowBox.x + topRowBox.width,
      );

      expect(selectorBox.x).toBeGreaterThanOrEqual(selectorRowBox.x);
      expect(selectorBox.y).toBeGreaterThanOrEqual(selectorRowBox.y);
      expect(selectorBox.x + selectorBox.width).toBeLessThanOrEqual(
        selectorRowBox.x + selectorRowBox.width,
      );
      expect(selectorBox.y + selectorBox.height).toBeLessThanOrEqual(
        selectorRowBox.y + selectorRowBox.height,
      );

      for (let index = 0; index < (await statusElements.count()); index += 1) {
        const statusBox = await statusElements.nth(index).boundingBox();
        expect(statusBox).not.toBeNull();
        if (statusBox === null) throw new Error('Status geometry is missing');

        expect(statusBox.x).toBeGreaterThanOrEqual(topRowBox.x);
        expect(statusBox.y).toBeGreaterThanOrEqual(topRowBox.y);
        expect.soft(statusBox.y).toBeGreaterThanOrEqual(topRowBox.y);
        expect
          .soft(
            selectorBox.x >= statusBox.x + statusBox.width ||
              statusBox.x >= selectorBox.x + selectorBox.width ||
              selectorBox.y >= statusBox.y + statusBox.height ||
              statusBox.y >= selectorBox.y + selectorBox.height,
          )
          .toBe(true);
      }

      await expect(
        selector.locator(
          'xpath=ancestor::div[contains(@class, "console-tabbar-top")]',
        ),
      ).toHaveCount(viewport.selectorInBottomRow ? 0 : 1);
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
      await page.evaluate(
        (storageKey) => localStorage.getItem(storageKey),
        CONSOLE_VERSION_STORAGE_KEY,
      ),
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
    await page.addInitScript(
      (storageKey) => localStorage.setItem(storageKey, 'v2'),
      CONSOLE_VERSION_STORAGE_KEY,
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
    await page.evaluate(
      (storageKey) => localStorage.setItem(storageKey, 'v2'),
      CONSOLE_VERSION_STORAGE_KEY,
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
    await page.addInitScript(
      (storageKey) => localStorage.setItem(storageKey, 'v2'),
      CONSOLE_VERSION_STORAGE_KEY,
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
    await page.addInitScript(
      (storageKey) => localStorage.setItem(storageKey, 'v2'),
      CONSOLE_VERSION_STORAGE_KEY,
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
