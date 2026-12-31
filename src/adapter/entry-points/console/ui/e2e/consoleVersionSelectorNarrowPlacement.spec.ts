import { expect, type Page, test } from '@playwright/test';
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

const readBox = async (page: Page, selector: string): Promise<Box> => {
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

const readLayout = async (page: Page) => ({
  top: await readBox(page, '.console-tabbar-top'),
  bottom: await readBox(page, '.console-tabbar-bottom'),
  title: await readBox(page, '.console-detail-title'),
});

const expectHeaderStyles = async (page: Page) => {
  const styles = await page.evaluate(() => {
    const top = document.querySelector<HTMLElement>('.console-tabbar-top');
    const bottom = document.querySelector<HTMLElement>(
      '.console-tabbar-bottom',
    );
    const status = document.querySelector<HTMLElement>('.console-tab-geninfo');
    if (top === null || bottom === null || status === null) {
      throw new Error('Header style targets are missing');
    }
    const topStyle = getComputedStyle(top);
    const bottomStyle = getComputedStyle(bottom);
    const statusStyle = getComputedStyle(status);
    return {
      topGap: topStyle.columnGap,
      topPadding: topStyle.padding,
      bottomGap: bottomStyle.columnGap,
      bottomPadding: bottomStyle.padding,
      statusPadding: statusStyle.padding,
      statusFontSize: statusStyle.fontSize,
      rootFontSize: getComputedStyle(document.documentElement).fontSize,
      statusColor: statusStyle.color,
    };
  });
  const { rootFontSize, ...headerStyles } = styles;
  expect(headerStyles).toEqual({
    topGap: '12px',
    topPadding: '4px 8px',
    bottomGap: '0px',
    bottomPadding: '0px 8px',
    statusPadding: '0px 4px',
    statusFontSize: `${Number.parseFloat(rootFontSize) * 0.6875}px`,
    statusColor: 'rgb(139, 148, 158)',
  });
};

const expectSelectorIsPressable = async (page: Page) => {
  const selector = page.getByRole('button', { name: 'Console version' });
  await expect(selector).toBeVisible();
  await expect(selector).toBeEnabled();
  await selector.click();
  await expect(page.getByRole('menuitemradio', { name: 'V1' })).toBeVisible();
  await expect(page.getByRole('menuitemradio', { name: 'V2' })).toBeVisible();
  await page.keyboard.press('Escape');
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

const expectSelectorPlacement = async (
  page: Page,
  expectedRow: 'top' | 'bottom',
  mainRowFits: boolean | undefined,
) => {
  const selector = await readBox(page, '.console-tab-version-selector');
  const row = await readBox(
    page,
    expectedRow === 'top' ? '.console-tabbar-top' : '.console-tabbar-bottom',
  );
  const actualRow = await page
    .locator('.console-tab-version-selector')
    .evaluate((element) =>
      element.closest('.console-tabbar-top') !== null ? 'top' : 'bottom',
    );
  expect(actualRow).toBe(expectedRow);
  expect(selector.x + selector.width).toBeLessThanOrEqual(row.x + row.width);
  expect(selector.x + selector.width).toBeGreaterThanOrEqual(
    row.x + row.width - 16,
  );
  expect(selector.y).toBeGreaterThanOrEqual(row.y);
  expect(selector.y + selector.height).toBeLessThanOrEqual(row.y + row.height);

  const otherBoxes = await page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>('.console-tab-geninfo'),
      ...document.querySelectorAll<HTMLElement>('.console-detail-title'),
      ...document.querySelectorAll<HTMLElement>('.console-composer-input'),
      ...document.querySelectorAll<HTMLElement>('button'),
    ]
      .filter((element) => !element.closest('.console-tab-version-selector'))
      .filter((element) => !element.closest('.console-offline-bar'))
      .map((element) => {
        const box = element.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      })
      .filter((box) => box.width > 0 && box.height > 0),
  );
  expect(otherBoxes.some((otherBox) => overlaps(selector, otherBox))).toBe(
    false,
  );
  if (mainRowFits === true) {
    const topOverflow = await page
      .locator('.console-tabbar-top')
      .evaluate((element) => element.scrollWidth > element.clientWidth);
    expect(topOverflow).toBe(false);
  }
  await expectTabsRemainReachable(page);
};

const readPlainPlacementMeasurement = async (page: Page) =>
  page.evaluate(() => {
    const top = document.querySelector<HTMLElement>('.console-tabbar-top');
    if (top === null) {
      throw new Error('Plain placement targets are missing');
    }
    const selector = top.querySelector<HTMLElement>(
      '.console-tab-version-selector',
    );
    if (selector === null) {
      throw new Error('Plain placement targets are missing');
    }

    const topStyle = getComputedStyle(top);
    const gap = Number.parseFloat(topStyle.columnGap);
    const padding =
      Number.parseFloat(topStyle.paddingLeft) +
      Number.parseFloat(topStyle.paddingRight);
    const children = [...top.children].filter(
      (child) => child !== selector,
    ) as HTMLElement[];
    const originalStyles = children.map((child) => child.getAttribute('style'));

    children.forEach((child) => {
      child.style.flex = '0 0 auto';
      child.style.minWidth = 'max-content';
      child.style.width = 'max-content';
      child.style.maxWidth = 'none';
      child.style.overflow = 'visible';
      child.style.textOverflow = 'clip';
      child.style.whiteSpace = 'nowrap';
    });

    const naturalWidths = children.map(
      (child) => child.getBoundingClientRect().width,
    );
    const selectorWidth = selector.getBoundingClientRect().width;
    children.forEach((child, index) => {
      const originalStyle = originalStyles[index];
      if (originalStyle === null) child.removeAttribute('style');
      else child.setAttribute('style', originalStyle);
    });

    const mainWidth =
      padding +
      naturalWidths.reduce((total, width) => total + width, 0) +
      Math.max(0, naturalWidths.length - 1) * gap;
    const selectorWidthWithGap =
      mainWidth + selectorWidth + (naturalWidths.length > 0 ? gap : 0);
    return {
      mainRowFits: mainWidth <= top.clientWidth,
      selectorFits: selectorWidthWithGap <= top.clientWidth,
    };
  });

const runState = async (
  page: Page,
  context: { setOffline(offline: boolean): Promise<void> },
  width: number,
  state: 'plain' | 'offline' | 'held',
) => {
  await page.setViewportSize({ width, height: 850 });
  const harness = await startConsoleE2eHarness({
    fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
  });
  try {
    await openFixtureItem(page, harness);
    const baseline = await readLayout(page);
    await expectHeaderStyles(page);
    if (state === 'offline') {
      harness.cutNetwork();
      await context.setOffline(true);
      await expect(
        page.locator('.console-offline-bar[data-state="offline"]'),
      ).toBeVisible();
    } else if (state === 'held') {
      await page.route('**/api/comment', (route) => route.abort());
      await page.locator('.console-composer-input').fill(COMMENT_BODY);
      await page.getByRole('button', { name: 'Comment', exact: true }).click();
      await expect(
        page.locator('.console-offline-bar[data-state="held"]'),
      ).toBeVisible();
    }

    await expectSelectorIsPressable(page);
    const measurement =
      state === 'plain' ? await readPlainPlacementMeasurement(page) : undefined;
    const expectedRow =
      state === 'plain' && measurement?.selectorFits === true
        ? 'top'
        : 'bottom';
    await expectSelectorPlacement(page, expectedRow, measurement?.mainRowFits);
    const current = await readLayout(page);
    expect(current.top.height).toBe(baseline.top.height);
    expect(current.bottom.height).toBe(baseline.bottom.height);
    expect(current.title).toEqual(baseline.title);
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
};

for (const width of VIEWPORTS) {
  for (const state of ['plain', 'offline', 'held'] as const) {
    test(`${state} state keeps the selector reachable at ${width}px`, async ({
      page,
      context,
    }) => runState(page, context, width, state));
  }
}
