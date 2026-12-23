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

  const topBox = await requireBox(page.locator('.console-tabbar-top'));
  const indicatorBox = await requireBox(
    page.locator('.console-offline-bar[data-state="held"]'),
  );
  const summaryBox = await requireBox(
    page.locator('.console-offline-bar-summary'),
  );
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  expect(indicatorBox.x).toBeGreaterThanOrEqual(0);
  expect(indicatorBox.y).toBeGreaterThanOrEqual(0);
  expect(indicatorBox.x + indicatorBox.width).toBeLessThanOrEqual(
    viewport?.width ?? 0,
  );
  expect(indicatorBox.y).toBeGreaterThanOrEqual(topBox.y);
  expect(indicatorBox.y + indicatorBox.height).toBeLessThanOrEqual(
    topBox.y + topBox.height,
  );
  expect(indicatorBox.x + indicatorBox.width).toBeGreaterThanOrEqual(
    (viewport?.width ?? 0) - 16,
  );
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
      : viewport?.width === 411
        ? '1 queued ▸'
        : 'Held · 1 queued ▸',
    { useInnerText: true },
  );

  const indicatorBox = await requireBox(
    page.locator('.console-offline-bar[data-state="held"]'),
  );
  const bottomBox = await requireBox(page.locator('.console-tabbar-bottom'));
  expect(indicatorBox.y + indicatorBox.height).toBeLessThanOrEqual(bottomBox.y);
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

    test('keeps the held indicator in the top row without shifting the issue view', async ({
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

    test('keeps the held indicator in the top row without shifting the issue view', async ({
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

    test('keeps the held indicator in the top row without shifting the issue view', async ({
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

type ProductionHeaderStyleSnapshot = {
  top: Record<string, string>;
  controls: Record<string, Record<string, string>>;
};

const productionHeaderHarnessOptions = {
  fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
  projectCode: 'kappa',
  dashboardProjectUrls: { kappa: FLEET_TASK_CREATE_URL },
};

const measureProductionHeaderStyles = async (
  page: Page,
): Promise<ProductionHeaderStyleSnapshot> =>
  page.evaluate(() => {
    const style = (element: Element): Record<string, string> => {
      const computed = getComputedStyle(element);
      return {
        display: computed.display,
        position: computed.position,
        columnGap: computed.columnGap,
        paddingLeft: computed.paddingLeft,
        paddingRight: computed.paddingRight,
        paddingTop: computed.paddingTop,
        paddingBottom: computed.paddingBottom,
        marginLeft: computed.marginLeft,
        marginRight: computed.marginRight,
      };
    };
    const top = document.querySelector<HTMLElement>('.console-tabbar-top');
    if (top === null) throw new Error('Top header is missing');
    const selectors = [
      '.console-tab-pjname-button',
      '.console-tab-project-link',
      '.console-timer-settings-button',
      '.console-tab-settings-button',
      '.console-task-create-button',
      '.console-tab-fleet-task-create-link',
    ];
    return {
      top: style(top),
      controls: Object.fromEntries(
        selectors.map((selector) => {
          const control = document.querySelector<HTMLElement>(selector);
          if (control === null)
            throw new Error(`Header control is missing: ${selector}`);
          return [selector, style(control)];
        }),
      ),
    };
  });

const assertProductionHeaderStyles = async (page: Page) => {
  const width = page.viewportSize()?.width;
  const measured = await measureProductionHeaderStyles(page);
  const expectedTop = {
    display: 'flex',
    position: 'static',
    columnGap: '12px',
    paddingLeft: '8px',
    paddingRight: '8px',
    paddingTop: '4px',
    paddingBottom: '4px',
    marginLeft: '0px',
    marginRight: '0px',
  };
  const expectedControls = {
    '.console-tab-pjname-button': {
      display: 'flex',
      position: 'static',
      columnGap: '3px',
      paddingLeft: '4px',
      paddingRight: '4px',
      paddingTop: '2px',
      paddingBottom: '2px',
      marginLeft: '0px',
      marginRight: '0px',
    },
    '.console-tab-project-link': {
      display: 'block',
      position: 'static',
      columnGap: 'normal',
      paddingLeft: '10px',
      paddingRight: '10px',
      paddingTop: '8px',
      paddingBottom: '8px',
      marginLeft: '0px',
      marginRight: '0px',
    },
    '.console-timer-settings-button': {
      display: 'block',
      position: 'static',
      columnGap: 'normal',
      paddingLeft: '12px',
      paddingRight: '12px',
      paddingTop: '8px',
      paddingBottom: '8px',
      marginLeft: '0px',
      marginRight: '0px',
    },
    '.console-tab-settings-button': {
      display: 'block',
      position: 'static',
      columnGap: 'normal',
      paddingLeft: '12px',
      paddingRight: '12px',
      paddingTop: '8px',
      paddingBottom: '8px',
      marginLeft: '4px',
      marginRight: '0px',
    },
    '.console-task-create-button': {
      display: 'block',
      position: 'static',
      columnGap: 'normal',
      paddingLeft: '12px',
      paddingRight: '12px',
      paddingTop: '8px',
      paddingBottom: '8px',
      marginLeft: '4px',
      marginRight: '0px',
    },
    '.console-tab-fleet-task-create-link': {
      display: 'block',
      position: 'static',
      columnGap: 'normal',
      paddingLeft: '6px',
      paddingRight: '6px',
      paddingTop: '2px',
      paddingBottom: '2px',
      marginLeft: '0px',
      marginRight: '0px',
    },
  };
  const shouldPin = width === 411 || width === 1280;
  expect(shouldPin ? measured.top : null).toEqual(
    shouldPin ? expectedTop : null,
  );
  expect(shouldPin ? measured.controls : null).toEqual(
    shouldPin ? expectedControls : null,
  );
};

const assertProductionIndicator = async (
  page: Page,
  state: 'held' | 'offline' | 'flushing' | 'failed',
  baseline: LayoutMeasurement,
) => {
  const indicator = page.locator(`.console-offline-bar[data-state="${state}"]`);
  await expect(indicator).toBeVisible();
  const box = await requireBox(indicator);
  expect(box.width).toBeGreaterThanOrEqual(24);
  expect(box.height).toBeGreaterThanOrEqual(24);
  const text = await indicator.innerText();
  expect(text).toMatch(
    state === 'flushing'
      ? /↻/
      : state === 'failed'
        ? /⚠\s*\d/
        : state === 'held'
          ? /\d/
          : /⚡/,
  );
  const fits = await indicator.evaluate((element) => {
    const summary = element.querySelector<HTMLElement>(
      '.console-offline-bar-summary',
    );
    return summary !== null && summary.scrollWidth <= summary.clientWidth;
  });
  expect(fits).toBe(true);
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

const runProductionHeldScenario = async (
  page: Page,
  harness: ConsoleE2eHarness,
) => {
  await openFixtureItem(page, harness);
  await assertProductionHeaderStyles(page);
  const baseline = await measureLayout(page);
  await page.route('**/api/comment', (route) => route.abort());
  await page.locator('.console-composer-input').fill('production held comment');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(
    page.locator('.console-offline-bar[data-state="held"]'),
  ).toBeVisible();
  await assertProductionIndicator(page, 'held', baseline);
  await assertProductionHeaderRectsDoNotIntersect(page, false);
  const heldSummary = page.locator('.console-offline-bar-summary');
  const heldSummaryText = await heldSummary.innerText();
  expect(heldSummaryText).toMatch(/1/);
  expect(heldSummaryText).toContain('▸');
  await expect(heldSummary).toHaveText(
    page.viewportSize()?.width === 411
      ? '1 ▸'
      : page.viewportSize()?.width === 1280
        ? 'Held · 1 queued ▸'
        : /1.*▸/,
    { useInnerText: true },
  );
  await page.locator('.console-offline-bar-summary').click();
  await expect(page.locator('.console-offline-bar-list')).toBeVisible();
  await assertProductionHeaderRectsDoNotIntersect(page, true);
  await page.getByRole('button', { name: /^Discard #720 / }).click();
};

for (const width of [360, 375, 390, 411, 1280]) {
  test.describe(`production header held coverage ${width}px`, () => {
    test.use({
      viewport: { width, height: width === 1280 ? 800 : 780 },
      hasTouch: width < 500,
      isMobile: width < 500,
    });
    test(`held indicator at ${width}px`, async ({ page }) => {
      const harness = await startConsoleE2eHarness(
        productionHeaderHarnessOptions,
      );
      try {
        await runProductionHeldScenario(page, harness);
      } finally {
        await harness.stop();
      }
    });
  });
}
