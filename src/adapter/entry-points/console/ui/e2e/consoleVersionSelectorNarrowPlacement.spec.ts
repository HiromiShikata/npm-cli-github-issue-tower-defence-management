import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import {
  CONSOLE_E2E_PJCODE,
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const FLEET_TASK_CREATE_URL =
  'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management';

type Box = {
  x: number;
  y: number;
  width: number;
  height: number;
};

type HeaderMeasurement = {
  top: Box;
  bottom: Box;
  selector: Box;
  bar: Box;
  barInTopRow: boolean;
  barInTabRow: boolean;
};

type RowMeasurement = {
  topHeight: number;
  bottomHeight: number;
  title: Box;
  composer: Box;
};

const measureHeader = (page: Page): Promise<HeaderMeasurement> =>
  page.evaluate(() => {
    const requireElement = (selector: string): HTMLElement => {
      const element = document.querySelector<HTMLElement>(selector);
      if (element === null) throw new Error(`${selector} is missing`);
      return element;
    };
    const toBox = (element: HTMLElement): Box => {
      const box = element.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    };
    const top = requireElement('.console-tabbar-top');
    const bottom = requireElement('.console-tabbar-bottom');
    const bar = requireElement('.console-offline-bar[data-state="offline"]');
    return {
      top: toBox(top),
      bottom: toBox(bottom),
      selector: toBox(requireElement('.console-tab-version-selector')),
      bar: toBox(bar),
      barInTopRow: top.contains(bar),
      barInTabRow: bottom.contains(bar),
    };
  });

const measureRows = (page: Page): Promise<RowMeasurement> =>
  page.evaluate(() => {
    const requireElement = (selector: string): HTMLElement => {
      const element = document.querySelector<HTMLElement>(selector);
      if (element === null) throw new Error(`${selector} is missing`);
      return element;
    };
    const toBox = (element: HTMLElement): Box => {
      const box = element.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    };
    return {
      topHeight: requireElement('.console-tabbar-top').getBoundingClientRect()
        .height,
      bottomHeight: requireElement(
        '.console-tabbar-bottom',
      ).getBoundingClientRect().height,
      title: toBox(requireElement('.console-detail-title')),
      composer: toBox(requireElement('.console-composer-input')),
    };
  });

const openFixtureItem = async (page: Page, harness: ConsoleE2eHarness) => {
  await page.goto(harness.appRootUrl);
  await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
  await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
  await expect(page.locator('.console-composer-input')).toBeVisible();
};

const goOffline = async (
  page: Page,
  context: BrowserContext,
  harness: ConsoleE2eHarness,
) => {
  await context.setOffline(true);
  harness.cutNetwork();
  await expect(
    page.locator('.console-offline-bar[data-state="offline"]'),
  ).toBeVisible();
};

const expectSelectorAtTopRight = (header: HeaderMeasurement) => {
  const topRight = header.top.x + header.top.width;
  const selectorRight = header.selector.x + header.selector.width;
  expect(selectorRight).toBeLessThanOrEqual(topRight);
  expect(selectorRight).toBeGreaterThanOrEqual(topRight - 16);
  expect(header.selector.y).toBeGreaterThanOrEqual(header.top.y);
  expect(header.selector.y + header.selector.height).toBeLessThanOrEqual(
    header.top.y + header.top.height,
  );
};

const NARROW_WIDTHS = [360, 411, 412];

for (const width of NARROW_WIDTHS) {
  test(`at ${width} px the submit indicator moves to the tab row and the selector stays at the top-right of the upper row`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width, height: 850 });
    const harness = await startConsoleE2eHarness({
      fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
    });
    try {
      await openFixtureItem(page, harness);
      await goOffline(page, context, harness);
      const header = await measureHeader(page);
      expect(header.barInTopRow).toBe(false);
      expect(header.barInTabRow).toBe(true);
      expect(header.bar.y).toBeGreaterThanOrEqual(
        header.top.y + header.top.height,
      );
      expectSelectorAtTopRight(header);
    } finally {
      await context.setOffline(false);
      await harness.stop();
    }
  });
}

test('at 412 px the submit indicator covers no selector and the tabs under it stay reachable by scrolling', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 412, height: 850 });
  const harness = await startConsoleE2eHarness({
    fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
  });
  try {
    await openFixtureItem(page, harness);
    await goOffline(page, context, harness);
    const header = await measureHeader(page);
    expect(header.bar.x + header.bar.width).toBeLessThanOrEqual(
      header.bottom.x + header.bottom.width,
    );
    expect(header.bar.x + header.bar.width).toBeGreaterThanOrEqual(
      header.bottom.x + header.bottom.width - 16,
    );
    expect(
      header.bar.x + header.bar.width <= header.selector.x ||
        header.selector.x + header.selector.width <= header.bar.x ||
        header.bar.y >= header.selector.y + header.selector.height ||
        header.selector.y >= header.bar.y + header.bar.height,
    ).toBe(true);

    const selectorCovered = await page.evaluate(() => {
      const selector = document.querySelector<HTMLElement>(
        '.console-tab-version-selector button',
      );
      if (selector === null) throw new Error('Version selector is missing');
      const box = selector.getBoundingClientRect();
      const hit = document.elementFromPoint(
        box.x + box.width / 2,
        box.y + box.height / 2,
      );
      return hit !== null && selector.contains(hit);
    });
    expect(selectorCovered).toBe(true);

    const lastTabReachable = await page.evaluate(() => {
      const scroll = document.querySelector<HTMLElement>(
        '.console-tabbar-bottom .console-tab-scroll',
      );
      const tabs = document.querySelectorAll<HTMLElement>(
        '.console-tabbar-bottom .console-tab',
      );
      if (scroll === null || tabs.length === 0) {
        throw new Error('Tab row is missing');
      }
      scroll.scrollLeft = scroll.scrollWidth;
      const last = tabs[tabs.length - 1];
      const box = last.getBoundingClientRect();
      const hit = document.elementFromPoint(
        box.x + box.width / 2,
        box.y + box.height / 2,
      );
      return hit !== null && last.contains(hit);
    });
    expect(lastTabReachable).toBe(true);
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
});

test('at 1280 px the submit indicator stays in the upper row with the selector at its top-right', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const harness = await startConsoleE2eHarness({
    fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
  });
  try {
    await openFixtureItem(page, harness);
    await goOffline(page, context, harness);
    const header = await measureHeader(page);
    expect(header.barInTopRow).toBe(true);
    expect(header.barInTabRow).toBe(false);
    expectSelectorAtTopRight(header);
    expect(
      header.selector.x - (header.bar.x + header.bar.width),
    ).toBeGreaterThanOrEqual(0);
    expect(
      header.selector.x - (header.bar.x + header.bar.width),
    ).toBeLessThanOrEqual(16);
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
});

const SELECTOR_WIDTHS = [360, 412, 1280];

for (const width of SELECTOR_WIDTHS) {
  test(`at ${width} px the upper row, tab row, title and open composer do not move when the submit indicator appears`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width, height: 850 });
    const harness = await startConsoleE2eHarness({
      fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
    });
    try {
      await openFixtureItem(page, harness);
      const baseline = await measureRows(page);
      await goOffline(page, context, harness);
      expect(await measureRows(page)).toEqual(baseline);
    } finally {
      await context.setOffline(false);
      await harness.stop();
    }
  });
}

test('a stored V1 preference keeps a direct V1 tab open on the V1 URL', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.addInitScript(() =>
      localStorage.setItem('tdpm-console-version', 'v1'),
    );
    await page.goto(`${harness.appUrl.split('?')[0]}`);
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
