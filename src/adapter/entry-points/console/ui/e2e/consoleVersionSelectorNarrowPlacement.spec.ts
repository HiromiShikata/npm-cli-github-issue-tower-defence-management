import { expect, type Page, test } from '@playwright/test';
import { CONSOLE_VERSION_STORAGE_KEY } from '../src/features/console/lib/consoleVersionPreference';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const FLEET_TASK_CREATE_URL =
  'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management';
const COMMENT_BODY = 'version selector placement';
const VIEWPORTS = [360, 411, 412, 1280];

type Box = { x: number; y: number; width: number; height: number };

const box = async (page: Page, selector: string): Promise<Box> => {
  const value = await page.locator(selector).boundingBox();
  expect(value).not.toBeNull();
  if (value === null) throw new Error(`${selector} has no box`);
  return value;
};

const overlaps = (left: Box, right: Box): boolean =>
  left.x < right.x + right.width &&
  right.x < left.x + left.width &&
  left.y < right.y + right.height &&
  right.y < left.y + left.height;

const openFixtureItem = async (page: Page, harness: ConsoleE2eHarness) => {
  await page.goto(harness.appRootUrl);
  await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
  await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
  await expect(page.locator('.console-composer-input')).toBeVisible();
};

const measureRows = async (page: Page) => ({
  top: await box(page, '.console-tabbar-top'),
  bottom: await box(page, '.console-tabbar-bottom'),
  title: await box(page, '.console-detail-title'),
});

const expectSelectorIsPressable = async (page: Page) => {
  const selector = page.getByRole('button', { name: 'Console version' });
  await expect(selector).toBeVisible();
  await expect(selector).toBeEnabled();
  await selector.click();
  await expect(page.getByRole('menuitemradio', { name: 'V1' })).toBeVisible();
  await expect(page.getByRole('menuitemradio', { name: 'V2' })).toBeVisible();
  await page.keyboard.press('Escape');
};

const expectSelectorDoesNotOverlap = async (page: Page) => {
  const selectorBox = await box(page, '.console-tab-version-selector');
  const boxes = await page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>('.console-tab-geninfo'),
      ...document.querySelectorAll<HTMLElement>('.console-detail-title'),
      ...document.querySelectorAll<HTMLElement>('.console-composer-input'),
      ...document.querySelectorAll<HTMLElement>('button'),
    ]
      .filter((element) => !element.closest('.console-tab-version-selector'))
      .filter((element) => !element.closest('.console-offline-bar'))
      .filter((element) => {
        const elementBox = element.getBoundingClientRect();
        return elementBox.width > 0 && elementBox.height > 0;
      })
      .map((element) => {
        const elementBox = element.getBoundingClientRect();
        return {
          x: elementBox.x,
          y: elementBox.y,
          width: elementBox.width,
          height: elementBox.height,
        };
      }),
  );
  expect(boxes.every((value) => !overlaps(selectorBox, value))).toBe(true);
};

const expectTabsRemainReachable = async (page: Page) => {
  const reachable = await page.evaluate(() => {
    const scroll = document.querySelector<HTMLElement>('.console-tab-scroll');
    const tabs = document.querySelectorAll<HTMLElement>('.console-tab');
    if (scroll === null || tabs.length === 0) return false;
    scroll.scrollLeft = scroll.scrollWidth;
    const last = tabs[tabs.length - 1];
    const lastBox = last.getBoundingClientRect();
    const hit = document.elementFromPoint(
      lastBox.left + lastBox.width / 2,
      lastBox.top + lastBox.height / 2,
    );
    return hit !== null && last.contains(hit);
  });
  expect(reachable).toBe(true);
};

const assertPlacement = async (
  page: Page,
  baseline: Awaited<ReturnType<typeof measureRows>>,
  hasBar: boolean,
) => {
  const measured = await measureRows(page);
  expect(measured.top.height).toBe(baseline.top.height);
  expect(measured.bottom.height).toBe(baseline.bottom.height);
  expect(measured.title).toEqual(baseline.title);

  const selector = await box(page, '.console-tab-version-selector');
  const selectorRow = await page
    .locator('.console-tab-version-selector')
    .evaluate((element) =>
      element.closest('.console-tabbar-top') !== null ? 'top' : 'bottom',
    );
  expect(selectorRow).toBe(hasBar ? 'bottom' : 'top');
  const row = await box(
    page,
    hasBar ? '.console-tabbar-bottom' : '.console-tabbar-top',
  );
  expect(selector.x + selector.width).toBeLessThanOrEqual(row.x + row.width);
  expect(selector.x + selector.width).toBeGreaterThanOrEqual(
    row.x + row.width - 16,
  );
  expect(selector.y).toBeGreaterThanOrEqual(row.y);
  expect(selector.y + selector.height).toBeLessThanOrEqual(
    row.y + row.height,
  );
  await expectSelectorDoesNotOverlap(page);
  await expectTabsRemainReachable(page);
};

const runScenario = async (
  page: Page,
  context: { setOffline(offline: boolean): Promise<void> },
  width: number,
  state: 'offline' | 'held',
) => {
  await page.setViewportSize({ width, height: 850 });
  const harness = await startConsoleE2eHarness({
    fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
  });
  try {
    await openFixtureItem(page, harness);
    const baseline = await measureRows(page);
    await expectSelectorIsPressable(page);
    if (state === 'offline') {
      harness.cutNetwork();
      await context.setOffline(true);
    } else {
      await page.route('**/api/comment', (route) => route.abort());
    }
    await page.locator('.console-composer-input').fill(COMMENT_BODY);
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(page.locator('.console-offline-bar')).toBeVisible();
    await expectSelectorIsPressable(page);
    await assertPlacement(page, baseline, true);
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
};

for (const width of VIEWPORTS) {
  test(`at ${width}px the selector is at the upper row end without a bar`, async ({
    page,
  }) => {
    const harness = await startConsoleE2eHarness({
      fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
    });
    try {
      await page.setViewportSize({ width, height: 850 });
      await openFixtureItem(page, harness);
      const baseline = await measureRows(page);
      await expectSelectorIsPressable(page);
      await assertPlacement(page, baseline, false);
    } finally {
      await harness.stop();
    }
  });

  test(`at ${width}px the selector moves to the tab row for an offline bar`, async ({
    page,
    context,
  }) => runScenario(page, context, width, 'offline'));

  test(`at ${width}px the selector moves to the tab row for a held indicator`, async ({
    page,
    context,
  }) => runScenario(page, context, width, 'held'));
}

test('the canonical version storage key is used by the V1 selector scenario', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.addInitScript(
      (storageKey) => localStorage.setItem(storageKey, 'v1'),
      CONSOLE_VERSION_STORAGE_KEY,
    );
    await page.goto(harness.appUrl);
    await expect(
      page.getByRole('button', { name: 'Console version' }),
    ).toHaveText('V1');
  } finally {
    await harness.stop();
  }
});
