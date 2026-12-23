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
    return [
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
      ...assertControlsAtScrollPosition('.console-tabbar-top', 'button, a', 0),
      ...assertControlsAtScrollPosition(
        '.console-tabbar-top',
        'button, a',
        top.scrollWidth - top.clientWidth,
      ),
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

const summaryWidthTier = (page: Page): 'narrow' | 'mobile' | 'wide' => {
  const width = page.viewportSize()?.width;
  if (width === 360) return 'narrow';
  return width === 411 ? 'mobile' : 'wide';
};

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
  const top = await requireBox(page.locator('.console-tabbar-top'));
  const bottom = await requireBox(page.locator('.console-tabbar-bottom'));
  const indicator = await requireBox(
    page.locator(`.console-offline-bar[data-state="${state}"]`),
  );
  await expect(
    page.locator(
      `.console-tabbar-top .console-tab-held-slot .console-offline-bar[data-state="${state}"]`,
    ),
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
  expect(indicator.x + indicator.width).toBeGreaterThanOrEqual(
    (viewport?.width ?? 0) - 16,
  );
  expect(summary.x).toBeGreaterThanOrEqual(0);
  expect(summary.x + summary.width).toBeLessThanOrEqual(viewport?.width ?? 0);
  expect(indicator.y + indicator.height).toBeLessThanOrEqual(bottom.y);
  expect(indicator.y).toBeGreaterThanOrEqual(top.y);
  expect(indicator.y + indicator.height).toBeLessThanOrEqual(
    top.y + top.height,
  );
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

  await context.setOffline(true);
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

  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('.console-offline-bar')).toHaveCount(0);
  expect(await measureLayout(page)).toEqual(baseline);

  await page.unroute('**/api/comment');

  await page.route('**/api/comment', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await route.continue();
  });
  await context.setOffline(true);
  await pressComment(page, 'flushing comment');
  await expect(
    page.locator('.console-offline-bar[data-state="offline"]'),
  ).toBeVisible();
  await context.setOffline(false);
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
  await expect(page.locator('.console-offline-bar')).toHaveCount(0);
  expect(await measureLayout(page)).toEqual(baseline);
  await page.unroute('**/api/comment');

  await context.setOffline(true);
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
  await context.setOffline(false);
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

const productionOfflineHarnessOptions = {
  fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
  projectCode: 'kappa',
  dashboardProjectUrls: { kappa: FLEET_TASK_CREATE_URL },
};

const assertProductionOfflineIndicator = async (
  page: Page,
  state: 'offline' | 'flushing' | 'failed',
  baseline: LayoutMeasurement,
) => {
  const indicator = page.locator(`.console-offline-bar[data-state="${state}"]`);
  await expect(indicator).toBeVisible();
  const box = await requireBox(indicator);
  expect(box.width).toBeGreaterThanOrEqual(24);
  expect(box.height).toBeGreaterThanOrEqual(24);
  const text = await indicator.innerText();
  expect(text).toMatch(
    state === 'flushing' ? /↻/ : state === 'failed' ? /⚠\s*\d/ : /⚡/,
  );
  const hit = await page.evaluate(() => {
    const element = document.querySelector<HTMLElement>(
      '.console-tab-held-slot .console-offline-bar',
    );
    if (element === null) throw new Error('Indicator is missing');
    const box = element.getBoundingClientRect();
    const target = document.elementFromPoint(
      box.left + box.width / 2,
      box.top + box.height / 2,
    );
    return target !== null && element.contains(target);
  });
  expect(hit).toBe(true);
  expect(await measureLayout(page)).toEqual(baseline);
};

const assertProductionHeaderRectsDoNotIntersect = async (
  page: Page,
  includeList: boolean,
) => {
  const overlaps = await page.evaluate((shouldIncludeList) => {
    const indicator = document.querySelector<HTMLElement>(
      '.console-tab-held-slot .console-offline-bar',
    );
    if (indicator === null) throw new Error('Indicator is missing');
    const rectangles = [
      { name: 'indicator', element: indicator },
      ...(shouldIncludeList
        ? [
            {
              name: 'list',
              element: document.querySelector<HTMLElement>(
                '.console-tab-held-slot .console-offline-bar-list',
              ),
            },
          ]
        : []),
    ].filter(
      (entry): entry is { name: string; element: HTMLElement } =>
        entry.element !== null,
    );
    const controls = [
      ...document.querySelectorAll<HTMLElement>(
        '.console-tabbar-top button, .console-tabbar-top a, .console-tabbar-top [role="button"], .console-tabbar-top input, .console-tabbar-top select',
      ),
    ].filter((control) => control.closest('.console-tab-held-slot') === null);
    const intersects = (left: DOMRect, right: DOMRect) =>
      left.left < right.right &&
      left.right > right.left &&
      left.top < right.bottom &&
      left.bottom > right.top;
    return rectangles.flatMap((rectangle) => {
      const rectangleBox = rectangle.element.getBoundingClientRect();
      return controls.flatMap((control) => {
        const controlBox = control.getBoundingClientRect();
        return intersects(rectangleBox, controlBox)
          ? [
              {
                element: rectangle.name,
                control:
                  control.getAttribute('aria-label') ??
                  control.textContent?.trim() ??
                  control.className,
                rectangle: {
                  x: rectangleBox.x,
                  y: rectangleBox.y,
                  width: rectangleBox.width,
                  height: rectangleBox.height,
                },
                controlRectangle: {
                  x: controlBox.x,
                  y: controlBox.y,
                  width: controlBox.width,
                  height: controlBox.height,
                },
              },
            ]
          : [];
      });
    });
  }, includeList);
  expect(overlaps).toEqual([]);
};

const runProductionOfflineScenario = async (
  page: Page,
  context: { setOffline: (offline: boolean) => Promise<void> },
  harness: ConsoleE2eHarness,
) => {
  await openFixtureItem(page, harness);
  const baseline = await measureLayout(page);
  await context.setOffline(true);
  await expect(
    page.locator('.console-offline-bar[data-state="offline"]'),
  ).toBeVisible();
  await assertProductionOfflineIndicator(page, 'offline', baseline);
  await assertProductionHeaderRectsDoNotIntersect(page, false);
  await pressComment(page, 'production offline queued comment');
  await assertProductionOfflineIndicator(page, 'offline', baseline);
  const queuedSummaryText = await page
    .locator('.console-offline-bar-summary')
    .innerText();
  expect(queuedSummaryText).toMatch(/⚡|1/);
  expect(queuedSummaryText).toContain('▸');
  await page.locator('.console-offline-bar-summary').click();
  await expect(page.locator('.console-offline-bar-list')).toBeVisible();
  await assertProductionHeaderRectsDoNotIntersect(page, true);
  await page.getByRole('button', { name: /^Discard #720 / }).click();
  await expect(
    page.locator('.console-offline-bar[data-state="offline"]'),
  ).toBeVisible();

  await page.unroute('**/api/comment');
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.route('**/api/comment', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.continue();
  });
  await context.setOffline(true);
  await pressComment(page, 'production sending comment');
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await assertProductionOfflineIndicator(page, 'flushing', baseline);
  await expect(page.locator('.console-offline-bar')).toHaveCount(0);

  await page.unroute('**/api/comment');
  await context.setOffline(true);
  await pressComment(page, 'production failed comment');
  let rejectionCount = 0;
  await page.route('**/api/comment', async (route) => {
    rejectionCount += 1;
    await route.fulfill({
      status: 422,
      body: JSON.stringify({ error: 'permanent rejection' }),
    });
  });
  await context.setOffline(false);
  const failed = page.locator('.console-offline-bar[data-state="failed"]');
  await expect(failed).toBeVisible();
  await assertProductionOfflineIndicator(page, 'failed', baseline);
  await assertProductionHeaderRectsDoNotIntersect(page, false);
  await failed.locator('.console-offline-bar-summary').click();
  await expect(page.locator('.console-offline-bar-list')).toBeVisible();
  await assertProductionHeaderRectsDoNotIntersect(page, true);
  const rejectionCountBeforeRetryAll = rejectionCount;
  await failed.getByRole('button', { name: 'Retry all' }).click();
  await expect
    .poll(() => rejectionCount)
    .toBeGreaterThan(rejectionCountBeforeRetryAll);
  const rejectionCountAfterRetryAll = rejectionCount;
  await failed.getByRole('button', { name: /^Retry #720 / }).click();
  await expect
    .poll(() => rejectionCount)
    .toBeGreaterThan(rejectionCountAfterRetryAll);
  await failed.getByRole('button', { name: /^Discard #720 / }).click();
  await expect(page.locator('.console-offline-bar')).toHaveCount(0);
};

for (const width of [360, 375, 390, 411, 1280]) {
  test.describe(`production header offline coverage ${width}px`, () => {
    test.use({
      viewport: { width, height: width === 1280 ? 800 : 780 },
      hasTouch: width < 500,
      isMobile: width < 500,
    });
    test(`offline, sending and failed indicators at ${width}px`, async ({
      page,
      context,
    }) => {
      const harness = await startConsoleE2eHarness(
        productionOfflineHarnessOptions,
      );
      try {
        await runProductionOfflineScenario(page, context, harness);
      } finally {
        await harness.stop();
      }
    });
  });
}
