import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eProductionScaleTaskDetailOptions,
  getConsoleE2eProductionScaleTaskUrls,
  startConsoleE2eHarness,
} from './consoleTestHarness';

test.setTimeout(180_000);

const PRODUCTION_SCALE_TASK_DETAIL: ConsoleE2eProductionScaleTaskDetailOptions =
  {
    openItemCount: 405,
    iceboxItemCount: 484,
    doneItemCount: 355,
    storyCount: 60,
    imagesPerItem: 3,
    bodyDelayMs: 0,
    commentDelayMs: 0,
    imageDelayMs: 0,
    imageBytes: 256,
    bodyBytes: 5_000,
    commentBytes: 5_000,
  };

const ITEM_COUNT =
  PRODUCTION_SCALE_TASK_DETAIL.openItemCount +
  PRODUCTION_SCALE_TASK_DETAIL.iceboxItemCount +
  PRODUCTION_SCALE_TASK_DETAIL.doneItemCount +
  PRODUCTION_SCALE_TASK_DETAIL.storyCount;
const PRESS_COUNT = 20;

const readStoredBodyCount = async (page: Page) =>
  page.evaluate(async (taskUrls) => {
    const apiCache = await caches.open('console-api-v1');
    const keys = await apiCache.keys();
    const bodyUrls = new Set(
      keys
        .filter((request) =>
          new URL(request.url).pathname.endsWith('/api/itembody'),
        )
        .map((request) => new URL(request.url).searchParams.get('url'))
        .filter((url): url is string => url !== null),
    );
    return taskUrls.filter((url) => bodyUrls.has(url)).length;
  }, getConsoleE2eProductionScaleTaskUrls(PRODUCTION_SCALE_TASK_DETAIL));

const waitForCacheKeyCountToStabilize = async (
  page: Page,
  cacheName: string,
): Promise<void> => {
  await page.evaluate(async (name) => {
    const deadline = performance.now() + 30_000;
    let previousKeyCount = -1;
    let unchangedSince = performance.now();
    while (
      performance.now() < deadline &&
      performance.now() - unchangedSince < 3_000
    ) {
      const keyCount = (await (await caches.open(name)).keys()).length;
      unchangedSince =
        keyCount === previousKeyCount ? unchangedSince : performance.now();
      previousKeyCount = keyCount;
      await new Promise<void>((resolve) => setTimeout(resolve, 250));
    }
  }, cacheName);
};

const installMeasurement = async (
  page: Page,
  storyListShownAt: number,
): Promise<void> => {
  await page.evaluate((shownAt) => {
    const state = window as unknown as {
      prefetchScanLongTasks: Array<{ startTime: number; duration: number }>;
      prefetchScanClicks: number[];
      prefetchScanObserver: PerformanceObserver;
    };
    state.prefetchScanLongTasks = [];
    state.prefetchScanClicks = [];
    state.prefetchScanObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        entry.startTime >= shownAt &&
          state.prefetchScanLongTasks.push({
            startTime: entry.startTime,
            duration: entry.duration,
          });
      }
    });
    state.prefetchScanObserver.observe({ type: 'longtask', buffered: true });
    document.addEventListener(
      'click',
      (event) => state.prefetchScanClicks.push(event.timeStamp),
      true,
    );
  }, storyListShownAt);
};

const measurePress = async (
  page: Page,
  storyName: string,
  pressNumber: number,
): Promise<{ paintMs: number; reordered: boolean }> => {
  const pressResult = page.evaluate(
    ({ name, expectedIndex }) =>
      new Promise<{ paintMs: number; reordered: boolean }>((resolve) => {
        const rows = () =>
          Array.from(
            document.querySelectorAll<HTMLElement>('li.console-story-list-row'),
          ).map(
            (row) => row.querySelector('.console-storytag')?.textContent ?? '',
          );
        const clickListener = (event: MouseEvent) => {
          const finish = () => {
            document.removeEventListener('click', clickListener, true);
            requestAnimationFrame(() =>
              requestAnimationFrame(() =>
                resolve({
                  paintMs: performance.now() - event.timeStamp,
                  reordered: true,
                }),
              ),
            );
          };
          const observer = new MutationObserver(() => {
            const movedIndex = rows().indexOf(name);
            movedIndex === expectedIndex && finish();
          });
          observer.observe(
            document.querySelector('.console-story-list') ?? document,
            {
              childList: true,
              subtree: true,
            },
          );
        };
        document.addEventListener('click', clickListener, true);
      }),
    { name: storyName, expectedIndex: pressNumber + 33 },
  );
  await page
    .locator('.console-story-list-row', { hasText: storyName })
    .getByRole('button', { name: 'Move down' })
    .click();
  return pressResult;
};

const readMeasurementAfterScanSettles = async (page: Page) =>
  page.evaluate(async (pressCount) => {
    const state = window as unknown as {
      prefetchScanLongTasks: Array<{ startTime: number; duration: number }>;
      prefetchScanClicks: number[];
      prefetchScanObserver: PerformanceObserver;
    };
    const deadline = performance.now() + 30_000;
    let previousTaskCount = state.prefetchScanLongTasks.length;
    let unchangedSince = performance.now();
    while (
      performance.now() < deadline &&
      performance.now() - unchangedSince < 3_000
    ) {
      await new Promise<void>((resolve) => setTimeout(resolve, 250));
      unchangedSince =
        state.prefetchScanLongTasks.length === previousTaskCount
          ? unchangedSince
          : performance.now();
      previousTaskCount = state.prefetchScanLongTasks.length;
    }
    state.prefetchScanObserver.disconnect();
    const longTasks = state.prefetchScanLongTasks;
    const scanStart = longTasks[0]?.startTime ?? Number.POSITIVE_INFINITY;
    const scanEnd = longTasks.reduce(
      (latest, task) => Math.max(latest, task.startTime + task.duration),
      0,
    );
    const clickTimes = state.prefetchScanClicks.slice(-pressCount);
    return {
      scanLongTaskCount: longTasks.length,
      scanLongestTaskMs: Math.max(...longTasks.map((task) => task.duration), 0),
      scanLongTaskTotalMs: longTasks.reduce(
        (total, task) => total + task.duration,
        0,
      ),
      clickCountDuringScan: clickTimes.filter(
        (time) => time >= scanStart && time <= scanEnd,
      ).length,
    };
  }, PRESS_COUNT);

test('measures stored prefetch scan and story move latency after reload', async ({
  page,
  context,
}) => {
  const taskUrls = getConsoleE2eProductionScaleTaskUrls(
    PRODUCTION_SCALE_TASK_DETAIL,
  );
  const harness = await startConsoleE2eHarness({
    productionScaleTaskDetail: PRODUCTION_SCALE_TASK_DETAIL,
  });
  try {
    await page.goto(harness.appRootUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => navigator.serviceWorker.controller !== null,
      undefined,
      { timeout: 10_000 },
    );
    await expect
      .poll(() => readStoredBodyCount(page), {
        timeout: 90_000,
        intervals: [1000],
      })
      .toBe(taskUrls.length);
    await waitForCacheKeyCountToStabilize(page, 'console-image-url-memo-v1');

    const client = await context.newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(
      page.locator('.console-tab', { hasText: 'Stories' }),
    ).toBeVisible();
    await page.locator('.console-tab', { hasText: 'Stories' }).click();
    await expect(page.locator('.console-story-list-row')).toHaveCount(
      PRODUCTION_SCALE_TASK_DETAIL.storyCount,
    );
    const storyListShownAt = await page.evaluate(() => performance.now());
    await installMeasurement(page, storyListShownAt);

    const pressResults: Array<{ paintMs: number; reordered: boolean }> = [];
    const storyName = 'Production scale story 33';
    for (let pressNumber = 0; pressNumber < PRESS_COUNT; pressNumber += 1) {
      pressResults.push(await measurePress(page, storyName, pressNumber));
    }

    const measurement = await readMeasurementAfterScanSettles(page);
    const clickPaintSamples = pressResults.map((result) => result.paintMs);
    const sortedSamples = [...clickPaintSamples].sort((a, b) => a - b);
    const result = {
      samples: clickPaintSamples,
      clickMinMs: sortedSamples[0],
      clickMedianMs: sortedSamples[Math.floor(sortedSamples.length / 2)],
      clickMaxMs: sortedSamples.at(-1),
      clickCountAtOrAbove100Ms: clickPaintSamples.filter(
        (sample) => sample >= 100,
      ).length,
      scanLongestTaskMs: measurement.scanLongestTaskMs,
      scanLongTaskCount: measurement.scanLongTaskCount,
      scanLongTaskTotalMs: measurement.scanLongTaskTotalMs,
      clickCountDuringScan: measurement.clickCountDuringScan,
      itemCount: ITEM_COUNT,
      cpuThrottlingRate: 4,
    };
    console.log(`PREFETCH_SCAN_LATENCY ${JSON.stringify(result)}`);
    expect(clickPaintSamples).toHaveLength(PRESS_COUNT);
    expect(pressResults.map((result) => result.reordered)).toEqual(
      Array.from({ length: PRESS_COUNT }, () => true),
    );
    expect(measurement.scanLongestTaskMs).toBeLessThan(500);
  } finally {
    await harness.stop();
  }
});
