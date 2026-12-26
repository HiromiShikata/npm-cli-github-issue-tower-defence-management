import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const FLEET_TASK_CREATE_URL =
  'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management';
const COMMENT_BODY = 'held indicator header placement';

type LayoutMeasurement = {
  topHeight: number;
  bottom: { x: number; y: number; width: number; height: number };
  title: { x: number; y: number; width: number; height: number };
  topScrollWidth: number;
};

type ElementBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

const requireBox = async (
  locator: ReturnType<Page['locator']>,
): Promise<ElementBox> => {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  if (box === null) throw new Error('Element box is missing');
  return box;
};

const measureLayout = async (page: Page): Promise<LayoutMeasurement> =>
  page.evaluate(() => {
    const top = document.querySelector<HTMLElement>('.console-tabbar-top');
    const bottom = document.querySelector<HTMLElement>(
      '.console-tabbar-bottom',
    );
    const title = document.querySelector<HTMLElement>('.console-detail-title');
    if (top === null || bottom === null || title === null) {
      throw new Error('Console layout measurement targets are missing');
    }
    const bottomBox = bottom.getBoundingClientRect();
    const titleBox = title.getBoundingClientRect();
    return {
      topHeight: top.getBoundingClientRect().height,
      bottom: {
        x: bottomBox.x,
        y: bottomBox.y,
        width: bottomBox.width,
        height: bottomBox.height,
      },
      title: {
        x: titleBox.x,
        y: titleBox.y,
        width: titleBox.width,
        height: titleBox.height,
      },
      topScrollWidth: top.scrollWidth,
    };
  });

const openFixtureItem = async (page: Page, harness: ConsoleE2eHarness) => {
  await page.goto(harness.appRootUrl);
  await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
  await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
  await expect(page.locator('.console-composer-input')).toBeVisible();
};

const assertHeaderPlacement = async (
  page: Page,
  zeroQueued: LayoutMeasurement,
  heldQueued: LayoutMeasurement,
) => {
  expect(heldQueued.topHeight).toBe(zeroQueued.topHeight);
  expect(heldQueued.bottom).toEqual(zeroQueued.bottom);
  expect(heldQueued.title).toEqual(zeroQueued.title);
  expect(heldQueued.topScrollWidth).toBe(zeroQueued.topScrollWidth);

  const summaryBox = await requireBox(
    page.locator('.console-offline-bar-summary'),
  );
  const indicatorBox = await requireBox(
    page.locator('.console-offline-bar[data-state="held"]'),
  );
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  expect(indicatorBox.x).toBeGreaterThanOrEqual(0);
  expect(indicatorBox.y).toBeGreaterThanOrEqual(0);
  expect(indicatorBox.x + indicatorBox.width).toBeLessThanOrEqual(
    viewport?.width ?? 0,
  );
  const selectorBox = await requireBox(
    page.locator('.console-tab-version-selector'),
  );
  expect(selectorBox.x + selectorBox.width).toBeGreaterThanOrEqual(
    (viewport?.width ?? 0) - 16,
  );
  const selectorButton = page.getByRole('button', { name: 'Console version' });
  await expect(page.locator('.console-tab-version-selector')).toBeVisible();
  await expect(selectorButton).toBeEnabled();
  await selectorButton.click();
  await expect(page.getByRole('menuitemradio', { name: 'V1' })).toBeVisible();
  await page.keyboard.press('Escape');
  const selectorHit = await page.evaluate(() => {
    const button = document.querySelector<HTMLElement>(
      '.console-tab-version-selector button',
    );
    if (button === null) return false;
    const box = button.getBoundingClientRect();
    const hit = document.elementFromPoint(
      box.left + box.width / 2,
      box.top + box.height / 2,
    );
    return hit !== null && button.contains(hit);
  });
  expect(selectorHit).toBe(true);
  const placement = await page.evaluate(() => {
    const top = document.querySelector<HTMLElement>('.console-tabbar-top');
    const bottom = document.querySelector<HTMLElement>(
      '.console-tabbar-bottom',
    );
    const selector = document.querySelector<HTMLElement>(
      '.console-tab-version-selector',
    );
    const bar = document.querySelector<HTMLElement>('.console-offline-bar');
    if (top === null || bottom === null || selector === null || bar === null) {
      throw new Error('Held indicator placement targets are missing');
    }
    const topBox = top.getBoundingClientRect();
    const selectorBox = selector.getBoundingClientRect();
    const barBox = bar.getBoundingClientRect();
    const rightmostControl = [...top.querySelectorAll<HTMLElement>('button, a')]
      .filter(
        (control) =>
          !control.closest('.console-tab-held-slot') &&
          !control.closest('.console-tab-version-selector') &&
          control.getBoundingClientRect().width > 0 &&
          control.getBoundingClientRect().height > 0,
      )
      .reduce(
        (right, control) =>
          Math.max(right, control.getBoundingClientRect().right),
        topBox.left,
      );
    const naturalWidth = Math.max(bar.scrollWidth, barBox.width);
    const topAvailableWidth = Math.max(
      0,
      selectorBox.left - rightmostControl - 8,
    );
    const fitsTopRow = naturalWidth <= topAvailableWidth;
    const inTopRow = barBox.top >= topBox.top && barBox.bottom <= topBox.bottom;
    const inTabRow =
      barBox.top >= bottom.getBoundingClientRect().top &&
      barBox.bottom <= bottom.getBoundingClientRect().bottom;
    const tabsAreReachableWithoutOverlap = [
      ...bottom.querySelectorAll<HTMLElement>('.console-tab'),
    ].every((tab) => {
      tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const tabBox = tab.getBoundingClientRect();
      const hit = document.elementFromPoint(
        tabBox.left + tabBox.width / 2,
        tabBox.top + tabBox.height / 2,
      );
      return (
        hit !== null &&
        tab.contains(hit) &&
        (tabBox.right <= barBox.left || tabBox.left >= barBox.right)
      );
    });
    return {
      fitsTopRow,
      inTopRow,
      inTabRow,
      rightGapToSelector: selectorBox.left - barBox.right,
      tabRowRightGap: bottom.getBoundingClientRect().right - barBox.right,
      tabsAreReachableWithoutOverlap,
    };
  });
  if (placement.fitsTopRow) {
    expect(placement.inTopRow).toBe(true);
    expect(placement.rightGapToSelector).toBeGreaterThanOrEqual(0);
    expect(placement.rightGapToSelector).toBeLessThanOrEqual(16);
  } else {
    expect(placement.inTabRow).toBe(true);
    expect(placement.tabRowRightGap).toBeGreaterThanOrEqual(0);
    expect(placement.tabRowRightGap).toBeLessThanOrEqual(16);
    expect(placement.tabsAreReachableWithoutOverlap).toBe(true);
  }
  expect(summaryBox.x).toBeGreaterThanOrEqual(0);
  expect(summaryBox.x + summaryBox.width).toBeLessThanOrEqual(
    viewport?.width ?? 0,
  );
};

const assertIndicatorClearsClickableHeaderControls = async (page: Page) => {
  const overlapping = await page.evaluate(() => {
    const indicator = document.querySelector<HTMLElement>(
      '.console-tab-held-slot .console-offline-bar',
    );
    if (indicator === null) throw new Error('Held indicator is missing');
    const box = indicator.getBoundingClientRect();
    return [
      ...document.querySelectorAll<HTMLElement>(
        '.console-tabbar-top button, .console-tabbar-top a',
      ),
    ]
      .filter((control) => control.closest('.console-tab-held-slot') === null)
      .filter((control) => {
        const controlBox = control.getBoundingClientRect();
        return (
          controlBox.width > 0 &&
          controlBox.height > 0 &&
          controlBox.left < box.right &&
          controlBox.right > box.left &&
          controlBox.top < box.bottom &&
          controlBox.bottom > box.top
        );
      })
      .map(
        (control) =>
          control.getAttribute('aria-label') ??
          control.textContent?.trim() ??
          control.className,
      );
  });
  expect(overlapping).toEqual([]);
};

const assertHeaderControlsAreOperable = async (page: Page) => {
  const results = await page.evaluate(() => {
    const assertControlsAtScrollPosition = (
      selector: '.console-tabbar-bottom' | '.console-tabbar-top',
      controlSelector: '.console-tab' | 'button, a',
      scrollLeft: number,
    ) => {
      const bar = document.querySelector<HTMLElement>(selector);
      if (bar === null) throw new Error(`${selector} is missing`);
      bar.scrollLeft = scrollLeft;
      const barBox = bar.getBoundingClientRect();
      const controls = [
        ...bar.querySelectorAll<HTMLElement>(controlSelector),
      ].filter(
        (control) =>
          !control.closest('.console-offline-bar') &&
          control.getBoundingClientRect().width > 0 &&
          control.getBoundingClientRect().height > 0,
      );
      return controls
        .filter((control) => {
          const box = control.getBoundingClientRect();
          const centerX = box.left + box.width / 2;
          const centerY = box.top + box.height / 2;
          return (
            centerX >= barBox.left &&
            centerX <= barBox.right &&
            centerY >= barBox.top &&
            centerY <= barBox.bottom &&
            centerX >= 0 &&
            centerX <= window.innerWidth &&
            centerY >= 0 &&
            centerY <= window.innerHeight
          );
        })
        .map((control) => {
          const box = control.getBoundingClientRect();
          const hit = document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          );
          return {
            selector,
            control: control.className,
            hitInsideControl: hit !== null && control.contains(hit),
          };
        });
    };

    const bottom = document.querySelector<HTMLElement>(
      '.console-tabbar-bottom',
    );
    const top = document.querySelector<HTMLElement>('.console-tabbar-top');
    if (bottom === null || top === null) {
      throw new Error('Console tab bars are missing');
    }
    const tabResults =
      window.innerWidth <= 412
        ? [...bottom.querySelectorAll<HTMLElement>('.console-tab')].map(
            (tab) => {
              tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
              const tabBox = tab.getBoundingClientRect();
              const bar = document.querySelector<HTMLElement>(
                '.console-offline-bar',
              );
              if (bar === null) {
                return {
                  selector: '.console-tabbar-bottom' as const,
                  control: tab.className,
                  hitInsideControl: false,
                };
              }
              const barBox = bar.getBoundingClientRect();
              const hit = document.elementFromPoint(
                tabBox.left + tabBox.width / 2,
                tabBox.top + tabBox.height / 2,
              );
              return {
                selector: '.console-tabbar-bottom' as const,
                control: tab.className,
                hitInsideControl:
                  hit !== null &&
                  tab.contains(hit) &&
                  (tabBox.right <= barBox.left || tabBox.left >= barBox.right),
              };
            },
          )
        : [];
    const topResults =
      window.innerWidth <= 412
        ? (() => {
            const controls = [
              ...top.querySelectorAll<HTMLElement>('button, a'),
            ].filter(
              (control) =>
                !control.closest('.console-offline-bar') &&
                control.getBoundingClientRect().width > 0 &&
                control.getBoundingClientRect().height > 0,
            );
            const hitControls = new Set<HTMLElement>();
            for (const scrollLeft of [0, top.scrollWidth - top.clientWidth]) {
              top.scrollLeft = scrollLeft;
              const topBox = top.getBoundingClientRect();
              for (const control of controls) {
                const box = control.getBoundingClientRect();
                const hit = document.elementFromPoint(
                  box.left + box.width / 2,
                  box.top + box.height / 2,
                );
                if (
                  box.left + box.width / 2 >= topBox.left &&
                  box.left + box.width / 2 <= topBox.right &&
                  box.top + box.height / 2 >= topBox.top &&
                  box.top + box.height / 2 <= topBox.bottom &&
                  hit !== null &&
                  control.contains(hit)
                ) {
                  hitControls.add(control);
                }
              }
            }
            return controls.map((control) => ({
              selector: '.console-tabbar-top' as const,
              control: control.className,
              hitInsideControl: hitControls.has(control),
            }));
          })()
        : [];
    return [
      ...tabResults,
      ...(window.innerWidth > 412
        ? [
            ...assertControlsAtScrollPosition(
              '.console-tabbar-bottom',
              '.console-tab',
              0,
            ),
            ...assertControlsAtScrollPosition(
              '.console-tabbar-bottom',
              '.console-tab',
              bottom.scrollWidth - bottom.clientWidth,
            ),
          ]
        : []),
      ...(window.innerWidth <= 412
        ? topResults
        : [
            ...assertControlsAtScrollPosition(
              '.console-tabbar-top',
              'button, a',
              0,
            ),
            ...assertControlsAtScrollPosition(
              '.console-tabbar-top',
              'button, a',
              top.scrollWidth - top.clientWidth,
            ),
          ]),
    ];
  });
  expect(results.every((result) => result.hitInsideControl)).toBe(true);

  await page.evaluate(() => {
    const bottom = document.querySelector<HTMLElement>(
      '.console-tabbar-bottom',
    );
    const top = document.querySelector<HTMLElement>('.console-tabbar-top');
    if (bottom === null || top === null) {
      throw new Error('Console tab bars are missing');
    }
    bottom.scrollLeft = 0;
    top.scrollLeft = 0;
  });
};

const runHeaderPlacementScenario = async (
  page: Page,
  harness: ConsoleE2eHarness,
) => {
  await openFixtureItem(page, harness);
  const zeroQueued = await measureLayout(page);

  await page.route('**/api/comment', (route) => route.abort());
  await page.locator('.console-composer-input').fill(COMMENT_BODY);
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  const heldSummary = page.locator('.console-offline-bar-summary');
  await expect(heldSummary).toContainText('1 queued');
  await expect.poll(() => measureLayout(page)).toEqual(zeroQueued);

  const heldQueued = await measureLayout(page);
  await assertHeaderPlacement(page, zeroQueued, heldQueued);
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  await expect(heldSummary).toHaveText(
    viewport?.width === 360
      ? '1 ▸'
      : viewport?.width === 411 || viewport?.width === 412
        ? '1 queued ▸'
        : 'Held · 1 queued ▸',
    { useInnerText: true },
  );

  await assertHeaderControlsAreOperable(page);
  await assertIndicatorClearsClickableHeaderControls(page);

  await heldSummary.click();
  const heldList = page.locator('.console-offline-bar-list');
  await expect(heldList).toBeVisible();
  const listBox = await requireBox(heldList);
  const listItemText = page.locator('.console-offline-bar-row-label');
  await requireBox(listItemText);
  expect(listBox.x).toBeGreaterThanOrEqual(0);
  expect(listBox.y).toBeGreaterThanOrEqual(0);
  expect(listBox.x + listBox.width).toBeLessThanOrEqual(viewport?.width ?? 0);
  expect(listBox.y + listBox.height).toBeLessThanOrEqual(viewport?.height ?? 0);
  const hitInsideList = await page.evaluate(() => {
    const label = document.querySelector<HTMLElement>(
      '.console-offline-bar-row-label',
    );
    const list = document.querySelector<HTMLElement>(
      '.console-offline-bar-list',
    );
    if (label === null || list === null) return false;
    const labelBox = label.getBoundingClientRect();
    const hit = document.elementFromPoint(
      labelBox.left + labelBox.width / 2,
      labelBox.top + labelBox.height / 2,
    );
    return hit !== null && list.contains(hit);
  });
  expect(hitInsideList).toBe(true);
  expect(await measureLayout(page)).toEqual(heldQueued);

  await heldSummary.click();
  await expect(heldList).toBeHidden();
};

test.describe('held indicator header placement', () => {
  test.describe('narrow viewport', () => {
    test.use({
      viewport: { width: 360, height: 850 },
      hasTouch: true,
      isMobile: true,
    });

    test('places the held indicator according to available header width without shifting the issue view', async ({
      page,
    }) => {
      const harness = await startConsoleE2eHarness({
        fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
      });
      try {
        await runHeaderPlacementScenario(page, harness);
      } finally {
        await harness.stop();
      }
    });
  });

  test.describe('mobile viewport', () => {
    test.use({
      viewport: { width: 411, height: 850 },
      hasTouch: true,
      isMobile: true,
    });

    test('places the held indicator according to available header width without shifting the issue view', async ({
      page,
    }) => {
      const harness = await startConsoleE2eHarness({
        fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
      });
      try {
        await runHeaderPlacementScenario(page, harness);
      } finally {
        await harness.stop();
      }
    });
  });

  test.describe('small mobile viewport', () => {
    test.use({
      viewport: { width: 412, height: 850 },
      hasTouch: true,
      isMobile: true,
    });

    test('places the held indicator according to available header width without shifting the issue view', async ({
      page,
    }) => {
      const harness = await startConsoleE2eHarness({
        fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
      });
      try {
        await runHeaderPlacementScenario(page, harness);
      } finally {
        await harness.stop();
      }
    });
  });

  test.describe('desktop viewport', () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test('places the held indicator according to available header width without shifting the issue view', async ({
      page,
    }) => {
      const harness = await startConsoleE2eHarness({
        fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
      });
      try {
        await runHeaderPlacementScenario(page, harness);
      } finally {
        await harness.stop();
      }
    });
  });
});
