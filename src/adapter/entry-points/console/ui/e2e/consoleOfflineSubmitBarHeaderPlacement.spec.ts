import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const FLEET_TASK_CREATE_URL =
  'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management';

type ElementBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

type LayoutMeasurement = {
  topHeight: number;
  bottom: ElementBox;
  title: ElementBox;
  topScrollWidth: number;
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
    const toBox = (element: HTMLElement): ElementBox => {
      const box = element.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    };
    return {
      topHeight: top.getBoundingClientRect().height,
      bottom: toBox(bottom),
      title: toBox(title),
      topScrollWidth: top.scrollWidth,
    };
  });

const openFixtureItem = async (page: Page, harness: ConsoleE2eHarness) => {
  await page.goto(harness.appRootUrl);
  await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
  await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
  await expect(page.locator('.console-composer-input')).toBeVisible();
};

const assertHeaderControlsAreOperable = async (page: Page) => {
  const selector = page.locator('.console-tab-version-selector');
  const selectorButton = page.getByRole('button', { name: 'Console version' });
  await expect(selector).toBeVisible();
  await expect(selectorButton).toBeEnabled();
  await selectorButton.click();
  await expect(page.getByRole('menuitemradio', { name: 'V1' })).toBeVisible();
  await page.keyboard.press('Escape');
  const selectorBox = await requireBox(selector);
  const topBox = await requireBox(page.locator('.console-tabbar-top'));
  expect(selectorBox.x + selectorBox.width).toBeGreaterThanOrEqual(
    topBox.x + topBox.width - 16,
  );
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
      return [...bar.querySelectorAll<HTMLElement>(controlSelector)]
        .filter(
          (control) =>
            !control.closest('.console-offline-bar') &&
            control.getBoundingClientRect().width > 0 &&
            control.getBoundingClientRect().height > 0,
        )
        .filter((control) => {
          const box = control.getBoundingClientRect();
          return (
            box.left + box.width / 2 >= barBox.left &&
            box.left + box.width / 2 <= barBox.right &&
            box.top + box.height / 2 >= barBox.top &&
            box.top + box.height / 2 <= barBox.bottom &&
            box.left + box.width / 2 >= 0 &&
            box.left + box.width / 2 <= window.innerWidth &&
            box.top + box.height / 2 >= 0 &&
            box.top + box.height / 2 <= window.innerHeight
          );
        })
        .map((control) => {
          const box = control.getBoundingClientRect();
          const hit = document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          );
          return hit !== null && control.contains(hit);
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
              if (bar === null) return false;
              const barBox = bar.getBoundingClientRect();
              const hit = document.elementFromPoint(
                tabBox.left + tabBox.width / 2,
                tabBox.top + tabBox.height / 2,
              );
              return (
                hit !== null &&
                tab.contains(hit) &&
                (tabBox.right <= barBox.left || tabBox.left >= barBox.right)
              );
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
  expect(results.every(Boolean)).toBe(true);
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

const assertSubmitBarPlacement = async (page: Page) => {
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
      throw new Error('Submit bar placement targets are missing');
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
  const expectTopRow = (page.viewportSize()?.width ?? 0) > 412;
  expect(placement.inTopRow).toBe(expectTopRow);
  expect(placement.inTabRow).toBe(!expectTopRow);
  const rightGap = expectTopRow
    ? placement.rightGapToSelector
    : placement.tabRowRightGap;
  expect(rightGap).toBeGreaterThanOrEqual(0);
  expect(rightGap).toBeLessThanOrEqual(16);
  expect(expectTopRow || placement.tabsAreReachableWithoutOverlap).toBe(true);
};

const summaryWidthTier = (page: Page): 'narrow' | 'mobile' | 'wide' => {
  const width = page.viewportSize()?.width;
  if (width === 360) return 'narrow';
  return width === 411 || width === 412 || width === 768 ? 'mobile' : 'wide';
};

const offlineSummaryWithOneQueued = (page: Page): string | RegExp =>
  summaryWidthTier(page) === 'narrow'
    ? '⚡ · 1 ▸'
    : summaryWidthTier(page) === 'mobile'
      ? '⚡ Offline · 1 ▸'
      : /⚡ Offline · data \d{2}:\d{2} · next check \d{2}:\d{2} · 1 queued ▸/;

const assertIndicatorClearsClickableHeaderControls = async (page: Page) => {
  const overlapping = await page.evaluate(() => {
    const indicator = document.querySelector<HTMLElement>(
      '.console-tab-held-slot .console-offline-bar',
    );
    if (indicator === null) throw new Error('Submit indicator is missing');
    const box = indicator.getBoundingClientRect();
    return [
      ...document.querySelectorAll<HTMLElement>(
        '.console-tabbar-top button, .console-tabbar-top a',
      ),
    ]
      .filter((control) => control.closest('.console-tab-held-slot') === null)
      .filter((control) => control.closest('[role="menu"]') === null)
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

const assertIndicatorLayout = async (
  page: Page,
  baseline: LayoutMeasurement,
  state: 'offline' | 'flushing' | 'failed',
) => {
  const measured = await measureLayout(page);
  expect(measured.topHeight).toBe(baseline.topHeight);
  expect(measured.bottom).toEqual(baseline.bottom);
  expect(measured.title).toEqual(baseline.title);
  expect(measured.topScrollWidth).toBe(baseline.topScrollWidth);
  const indicator = await requireBox(
    page.locator(`.console-offline-bar[data-state="${state}"]`),
  );
  const expectedRow =
    (page.viewportSize()?.width ?? 0) > 412
      ? '.console-tabbar-top'
      : '.console-tabbar-bottom';
  await expect(
    page.locator(`${expectedRow} .console-offline-bar[data-state="${state}"]`),
  ).toHaveCount(1);
  const summary = await requireBox(
    page.locator('.console-offline-bar-summary'),
  );
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  expect(indicator.x).toBeGreaterThanOrEqual(0);
  expect(indicator.y).toBeGreaterThanOrEqual(0);
  expect(indicator.x + indicator.width).toBeLessThanOrEqual(
    viewport?.width ?? 0,
  );
  const selector = await requireBox(
    page.locator('.console-tab-version-selector'),
  );
  expect(selector.x + selector.width).toBeGreaterThanOrEqual(
    (viewport?.width ?? 0) - 16,
  );
  expect(summary.x).toBeGreaterThanOrEqual(0);
  expect(summary.x + summary.width).toBeLessThanOrEqual(viewport?.width ?? 0);
  await assertSubmitBarPlacement(page);
  await assertHeaderControlsAreOperable(page);
  await assertIndicatorClearsClickableHeaderControls(page);
};

const assertExpandedListIsUsable = async (page: Page) => {
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  const list = page.locator('.console-offline-bar-list');
  const listBox = await requireBox(list);
  expect(listBox.x).toBeGreaterThanOrEqual(0);
  expect(listBox.y).toBeGreaterThanOrEqual(0);
  expect(listBox.x + listBox.width).toBeLessThanOrEqual(viewport?.width ?? 0);
  expect(listBox.y + listBox.height).toBeLessThanOrEqual(viewport?.height ?? 0);
  const hitInsideList = await page.evaluate(() => {
    const label = document.querySelector<HTMLElement>(
      '.console-offline-bar-row-label',
    );
    const listElement = document.querySelector<HTMLElement>(
      '.console-offline-bar-list',
    );
    if (label === null || listElement === null) return false;
    const box = label.getBoundingClientRect();
    const hit = document.elementFromPoint(
      box.left + box.width / 2,
      box.top + box.height / 2,
    );
    return hit !== null && listElement.contains(hit);
  });
  expect(hitInsideList).toBe(true);
};

const pressComment = async (page: Page, body: string) => {
  await page.locator('.console-composer-input').fill(body);
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
};

const runHeaderPlacementScenario = async (
  page: Page,
  context: { setOffline: (offline: boolean) => Promise<void> },
  harness: ConsoleE2eHarness,
) => {
  await openFixtureItem(page, harness);
  const baseline = await measureLayout(page);

  const goOffline = async (): Promise<void> => {
    await context.setOffline(true);
    harness.cutNetwork();
  };
  const goOnline = async (): Promise<void> => {
    await context.setOffline(false);
    harness.restoreNetwork();
  };

  await goOffline();
  await expect(
    page.locator('.console-offline-bar[data-state="offline"]'),
  ).toBeVisible();
  const offlineSummary = page.locator('.console-offline-bar-summary');
  await expect(offlineSummary).toHaveText(
    summaryWidthTier(page) === 'narrow'
      ? '⚡'
      : summaryWidthTier(page) === 'mobile'
        ? '⚡ Offline'
        : /⚡ Offline · data \d{2}:\d{2} · next check \d{2}:\d{2}/,
    { useInnerText: true },
  );
  await assertIndicatorLayout(page, baseline, 'offline');

  await pressComment(page, 'offline queued comment');
  await expect(offlineSummary).toHaveText(
    summaryWidthTier(page) === 'narrow'
      ? '⚡ · 1 ▸'
      : summaryWidthTier(page) === 'mobile'
        ? '⚡ Offline · 1 ▸'
        : /⚡ Offline · data \d{2}:\d{2} · next check \d{2}:\d{2} · 1 queued ▸/,
    { useInnerText: true },
  );
  await assertIndicatorLayout(page, baseline, 'offline');
  await offlineSummary.click();
  await assertExpandedListIsUsable(page);
  await page.getByRole('button', { name: /^Discard #720 / }).click();
  await expect(
    page.locator('.console-offline-bar[data-state="offline"]'),
  ).toBeVisible();

  await goOnline();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('.console-offline-bar')).toHaveCount(0);
  expect(await measureLayout(page)).toEqual(baseline);

  await page.unroute('**/api/comment');

  let releaseFlushingComment: () => void = () => undefined;
  const flushingCommentReleased = new Promise<void>((resolve) => {
    releaseFlushingComment = resolve;
  });
  await goOffline();
  await pressComment(page, 'flushing comment');
  await expect(
    page.locator('.console-offline-bar[data-state="offline"]'),
  ).toBeVisible();
  await expect(page.locator('.console-offline-bar-summary')).toHaveText(
    offlineSummaryWithOneQueued(page),
    { useInnerText: true },
  );
  await page.route('**/api/comment', async (route) => {
    await flushingCommentReleased;
    await route.continue();
  });
  await goOnline();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const flushing = page.locator('.console-offline-bar[data-state="flushing"]');
  await expect(flushing).toBeVisible();
  await expect(flushing).toHaveText(
    summaryWidthTier(page) === 'narrow'
      ? '↻ 1 / 1'
      : summaryWidthTier(page) === 'mobile'
        ? '↻ sending 1 / 1'
        : '↻ Back online · sending 1 / 1',
    { useInnerText: true },
  );
  await assertIndicatorLayout(page, baseline, 'flushing');
  releaseFlushingComment();
  await expect(page.locator('.console-offline-bar')).toHaveCount(0);
  expect(await measureLayout(page)).toEqual(baseline);
  await page.unroute('**/api/comment');

  await goOffline();
  await pressComment(page, 'permanently rejected comment');
  await expect(page.locator('.console-offline-bar-summary')).toContainText(
    '1 queued',
  );
  let permanentRejectionRequestCount = 0;
  await page.route('**/api/comment', async (route) => {
    permanentRejectionRequestCount += 1;
    await route.fulfill({
      status: 422,
      body: JSON.stringify({ error: 'permanent rejection' }),
    });
  });
  await goOnline();
  const failed = page.locator('.console-offline-bar[data-state="failed"]');
  await expect(failed).toBeVisible();
  await expect(failed.locator('.console-offline-bar-summary')).toHaveText(
    summaryWidthTier(page) === 'narrow' ? '⚠ 1 ▸' : '⚠ 1 not sent ▸',
    { useInnerText: true },
  );
  await assertIndicatorLayout(page, baseline, 'failed');
  await failed.locator('.console-offline-bar-summary').click();
  await assertExpandedListIsUsable(page);
  await failed.getByRole('button', { name: 'Retry all' }).click();
  await expect.poll(() => permanentRejectionRequestCount).toBe(2);
  await failed.getByRole('button', { name: /^Retry #720 / }).click();
  await expect.poll(() => permanentRejectionRequestCount).toBe(3);
  await failed.getByRole('button', { name: /^Discard #720 / }).click();
  await expect(page.locator('.console-offline-bar')).toHaveCount(0);
  expect(await measureLayout(page)).toEqual(baseline);
};

test.describe('offline submit indicator header placement', () => {
  test.describe('narrow viewport', () => {
    test.use({
      viewport: { width: 360, height: 850 },
      hasTouch: true,
      isMobile: true,
    });

    test('keeps offline, flushing, and failed submit states in the header without shifting the issue view', async ({
      page,
      context,
    }) => {
      const harness = await startConsoleE2eHarness({
        fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
      });
      try {
        await runHeaderPlacementScenario(page, context, harness);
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

    test('keeps offline, flushing, and failed submit states in the header without shifting the issue view', async ({
      page,
      context,
    }) => {
      const harness = await startConsoleE2eHarness({
        fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
      });
      try {
        await runHeaderPlacementScenario(page, context, harness);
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

    test('keeps the offline summary and queued count in the tab row', async ({
      page,
      context,
    }) => {
      const harness = await startConsoleE2eHarness({
        fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
      });
      try {
        await runHeaderPlacementScenario(page, context, harness);
      } finally {
        await harness.stop();
      }
    });
  });

  test.describe('tablet viewport', () => {
    test.use({ viewport: { width: 768, height: 850 } });

    test('keeps the indicator separate from the selector and visible tabs', async ({
      page,
      context,
    }) => {
      const harness = await startConsoleE2eHarness({
        fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
      });
      try {
        await runHeaderPlacementScenario(page, context, harness);
      } finally {
        await harness.stop();
      }
    });
  });

  test.describe('desktop viewport', () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test('keeps offline, flushing, and failed submit states in the header without shifting the issue view', async ({
      page,
      context,
    }) => {
      const harness = await startConsoleE2eHarness({
        fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
      });
      try {
        await runHeaderPlacementScenario(page, context, harness);
      } finally {
        await harness.stop();
      }
    });
  });
});
