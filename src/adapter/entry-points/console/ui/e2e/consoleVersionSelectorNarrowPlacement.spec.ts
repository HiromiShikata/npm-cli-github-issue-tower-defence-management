import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const FLEET_TASK_CREATE_URL =
  'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management';
const VIEWPORTS = [360, 400, 412, 1280];
type State = 'plain' | 'offline' | 'held';
type Box = { x: number; y: number; width: number; height: number };
type Layout = {
  top: Box;
  topChildren: Box[];
  tabs: Box[];
  tabList: Box;
  title: Box;
  tabSlotWidth: number;
};

const openFixtureItem = async (page: Page, harness: ConsoleE2eHarness) => {
  await page.goto(harness.appRootUrl);
  await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
  await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
  await expect(page.locator('.console-composer-input')).toBeVisible();
};

const measureLayout = async (
  page: Page,
  hideSelector: boolean,
): Promise<Layout> =>
  page.evaluate((hide) => {
    const hidden = hide
      ? [
          ...document.querySelectorAll<HTMLElement>(
            '.console-tab-version-selector, .console-tab-version-slot',
          ),
        ]
      : [];
    for (const element of hidden) element.style.display = 'none';
    const toBox = (element: Element): Box => {
      const box = element.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    };
    const top = document.querySelector<HTMLElement>('.console-tabbar-top');
    const tabList = document.querySelector<HTMLElement>(
      '.console-tabbar-bottom',
    );
    const title = document.querySelector<HTMLElement>('.console-detail-title');
    if (top === null || tabList === null || title === null) {
      throw new Error('Console layout targets are missing');
    }
    const slot = document.querySelector<HTMLElement>(
      '.console-tab-version-slot',
    );
    const result = {
      tabSlotWidth: hide ? 0 : (slot?.getBoundingClientRect().width ?? 0),
      top: toBox(top),
      topChildren: [...top.children]
        .filter(
          (element) =>
            !element.classList.contains('console-tab-version-selector'),
        )
        .map(toBox),
      tabs: [...document.querySelectorAll('.console-tab')].map(toBox),
      tabList: toBox(tabList),
      title: toBox(title),
    };
    for (const element of hidden) element.style.removeProperty('display');
    return result;
  }, hideSelector);

const expectLayoutUnchanged = (actual: Layout, baseline: Layout) => {
  expect(actual.top).toEqual(baseline.top);
  expect(actual.topChildren).toEqual(baseline.topChildren);
  expect(actual.tabs).toEqual(baseline.tabs);
  expect(actual.tabList.x).toBe(baseline.tabList.x);
  expect(actual.tabList.y).toBe(baseline.tabList.y);
  expect(actual.tabList.height).toBe(baseline.tabList.height);
  expect(actual.tabList.width).toBeCloseTo(
    baseline.tabList.width - actual.tabSlotWidth,
    1,
  );
  expect(actual.title).toEqual(baseline.title);
};

const selectorFitsInUpperRow = async (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const top = document.querySelector<HTMLElement>('.console-tabbar-top');
    const selector = document.querySelector<HTMLElement>(
      '.console-tab-version-selector',
    );
    if (top === null || selector === null) {
      throw new Error('Selector placement targets are missing');
    }
    const style = getComputedStyle(top);
    const gap = Number.parseFloat(style.columnGap);
    const contentRight = Math.max(
      top.getBoundingClientRect().left,
      ...[...top.children]
        .filter(
          (element) =>
            !element.classList.contains('console-tab-version-selector') &&
            !element.classList.contains('console-tab-held-slot'),
        )
        .map((element) => element.getBoundingClientRect().right),
    );
    return (
      top.scrollWidth <= top.clientWidth &&
      contentRight + gap + selector.getBoundingClientRect().width <=
        top.getBoundingClientRect().right -
          Number.parseFloat(style.paddingRight)
    );
  });

const expectSelector = async (
  page: Page,
  expectedRow: 'top' | 'bottom',
  hasHeldIndicator: boolean,
) => {
  const selector = page.locator('.console-tab-version-selector');
  await expect(selector).toBeVisible();
  await expect(selector).toBeEnabled();
  await selector.click();
  await expect(page.getByRole('menuitemradio', { name: 'V1' })).toBeVisible();
  await expect(page.getByRole('menuitemradio', { name: 'V2' })).toBeVisible();
  await page.keyboard.press('Escape');
  expect(
    await selector.evaluate((element) =>
      element.closest('.console-tabbar-top') !== null ? 'top' : 'bottom',
    ),
  ).toBe(expectedRow);
  const geometry = await page.evaluate(
    ({ hasHeldIndicator: held }) => {
      const selectorElement = document.querySelector<HTMLElement>(
        '.console-tab-version-selector',
      );
      const top = document.querySelector<HTMLElement>('.console-tabbar-top');
      const tabList = document.querySelector<HTMLElement>(
        '.console-tabbar-bottom',
      );
      if (selectorElement === null || top === null || tabList === null) {
        throw new Error('Selector geometry targets are missing');
      }
      const selectorBox = selectorElement.getBoundingClientRect();
      const row = selectorElement.closest(
        '.console-tabbar-top, .console-tabbar-tabrow',
      );
      if (row === null) {
        throw new Error('Selector row is missing');
      }
      const rowBox = row.getBoundingClientRect();
      const tabListBox = tabList.getBoundingClientRect();
      const selectorLeft =
        row === top ? Number.POSITIVE_INFINITY : selectorBox.left;
      const others = [
        ...document.querySelectorAll<HTMLElement>(
          '.console-tabbar-top > *, .console-tab, .console-detail-title',
        ),
      ]
        .filter((element) => !element.closest('.console-tab-version-selector'))
        .filter((element) => !element.closest('.console-tab-version-slot'))
        .map((element) => {
          const box = element.getBoundingClientRect();
          if (!element.classList.contains('console-tab')) return box;
          const left = Math.max(box.left, tabListBox.left);
          const right = Math.min(box.right, tabListBox.right, selectorLeft);
          const top = Math.max(box.top, tabListBox.top);
          const bottom = Math.min(box.bottom, tabListBox.bottom);
          return {
            left,
            right,
            top,
            bottom,
            width: right - left,
            height: bottom - top,
          };
        })
        .filter((box) => box.width > 0 && box.height > 0);
      const overlaps = others.some(
        (box) =>
          selectorBox.left < box.right &&
          box.left < selectorBox.right &&
          selectorBox.top < box.bottom &&
          box.top < selectorBox.bottom,
      );
      const topStyle = getComputedStyle(top);
      const gap = Number.parseFloat(topStyle.columnGap);
      const topBox = top.getBoundingClientRect();
      const heldSlot = document.querySelector<HTMLElement>(
        '.console-tab-held-slot',
      );
      const rightLimit = held
        ? (() => {
            if (heldSlot === null) {
              throw new Error('Held indicator slot is missing');
            }
            return heldSlot.getBoundingClientRect().left - gap;
          })()
        : topBox.right - Number.parseFloat(topStyle.paddingRight);
      return {
        rightEdge: selectorBox.right,
        expectedRight: row === top ? rightLimit : rowBox.right,
        width: selectorBox.width,
        top: selectorBox.top,
        expectedTop:
          row === top
            ? top.offsetTop + (top.offsetHeight - selectorBox.height) / 2
            : rowBox.top + (rowBox.height - selectorBox.height) / 2,
        overlaps,
      };
    },
    { hasHeldIndicator },
  );
  expect(geometry.rightEdge).toBeCloseTo(geometry.expectedRight, 0);
  if (expectedRow === 'bottom') expect(geometry.width).toBe(56);
  expect(geometry.top).toBeCloseTo(geometry.expectedTop, 0);
  expect(geometry.overlaps).toBe(false);
};

const runScenario = async (
  page: Page,
  context: { setOffline(offline: boolean): Promise<void> },
  width: number,
  state: State,
) => {
  await page.setViewportSize({ width, height: 850 });
  const harness = await startConsoleE2eHarness({
    fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
  });
  try {
    await openFixtureItem(page, harness);
    let hasHeldIndicator = false;
    if (state === 'offline') {
      harness.cutNetwork();
      await context.setOffline(true);
      await expect(
        page.locator('.console-offline-bar[data-state="offline"]'),
      ).toBeVisible();
      hasHeldIndicator = true;
    }
    if (state === 'held') {
      await page.route('**/api/comment', (route) => route.abort());
      await page
        .locator('.console-composer-input')
        .fill('version selector placement');
      await page.getByRole('button', { name: 'Comment', exact: true }).click();
      await expect(
        page.locator('.console-offline-bar[data-state="held"]'),
      ).toBeVisible();
      hasHeldIndicator = true;
    }
    const expectedRow =
      state === 'plain'
        ? (await selectorFitsInUpperRow(page))
          ? 'top'
          : 'bottom'
        : width === 1280
          ? 'top'
          : 'bottom';
    expect(expectedRow).toBe(width === 1280 ? 'top' : 'bottom');
    await expectSelector(page, expectedRow, hasHeldIndicator);
    const baseline = await measureLayout(page, true);
    const actual = await measureLayout(page, false);
    expectLayoutUnchanged(actual, baseline);
    if (expectedRow === 'bottom') {
      const scrollResult = await page.evaluate(() => {
        const tabList = document.querySelector<HTMLElement>(
          '.console-tabbar-bottom',
        );
        const selector = document.querySelector<HTMLElement>(
          '.console-tab-version-selector',
        );
        const lastTab = [
          ...document.querySelectorAll<HTMLElement>('.console-tab'),
        ].at(-1);
        if (tabList === null || selector === null || lastTab === undefined) {
          throw new Error('Tab scrolling targets are missing');
        }
        tabList.scrollLeft = tabList.scrollWidth;
        const lastTabBox = lastTab.getBoundingClientRect();
        return {
          lastTabRight: lastTabBox.right,
          selectorLeft: selector.getBoundingClientRect().left,
        };
      });
      expect(scrollResult.lastTabRight).toBeLessThanOrEqual(
        scrollResult.selectorLeft,
      );
    }
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
};

for (const width of VIEWPORTS) {
  for (const state of ['plain', 'offline', 'held'] as const) {
    test(`${state} placement keeps V1 layout at ${width}px`, async ({
      page,
      context,
    }) => runScenario(page, context, width, state));
  }
}
