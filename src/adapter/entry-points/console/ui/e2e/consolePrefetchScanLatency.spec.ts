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
  };

const ITEM_COUNT =
  PRODUCTION_SCALE_TASK_DETAIL.openItemCount +
  PRODUCTION_SCALE_TASK_DETAIL.iceboxItemCount +
  PRODUCTION_SCALE_TASK_DETAIL.doneItemCount +
  PRODUCTION_SCALE_TASK_DETAIL.storyCount;
const PRESS_COUNT = 20;

const readStoredCounts = async (page: Page) =>
  page.evaluate(async (taskUrls) => {
    const apiCache = await caches.open('console-api-v1');
    const memoCache = await caches.open('console-image-url-memo-v1');
    const keys = await apiCache.keys();
    const bodyUrls = new Set(
      keys
        .filter((request) => new URL(request.url).pathname.endsWith('/api/itembody'))
        .map((request) => new URL(request.url).searchParams.get('url'))
        .filter((url): url is string => url !== null),
    );
    return {
      bodyCount: taskUrls.filter((url) => bodyUrls.has(url)).length,
      memoShardCount: (await memoCache.keys()).length,
    };
  }, getConsoleE2eProductionScaleTaskUrls(PRODUCTION_SCALE_TASK_DETAIL));

const installMeasurement = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    const state = window as unknown as {
      prefetchScanLongTasks: Array<{ startTime: number; duration: number }>;
      prefetchScanClicks: number[];
    };
    state.prefetchScanLongTasks = [];
    state.prefetchScanClicks = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        state.prefetchScanLongTasks.push({
          startTime: entry.startTime,
          duration: entry.duration,
        });
      }
    }).observe({ type: 'longtask', buffered: true });
    document.addEventListener(
      'click',
      (event) => state.prefetchScanClicks.push(event.timeStamp),
      true,
    );
  });
};

const measurePress = async (
  page: Page,
  storyName: string,
  pressNumber: number,
): Promise<number> => {
  const paintTime = page.evaluate(
    ({ name, expectedIndex }) =>
      new Promise<number>((resolve) => {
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
              requestAnimationFrame(() => resolve(performance.now() - event.timeStamp)),
            );
          };
          const observer = new MutationObserver(() => {
            const movedIndex = rows().indexOf(name);
            movedIndex === expectedIndex && finish();
          });
          observer.observe(document.querySelector('.console-story-list') ?? document, {
            childList: true,
            subtree: true,
          });
        };
        document.addEventListener('click', clickListener, true);
      }),
    { name: storyName, expectedIndex: pressNumber + 33 },
  );
  await page
    .locator('.console-story-list-row', { hasText: storyName })
    .getByRole('button', { name: 'Move down' })
    .click();
  return paintTime;
};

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
      .poll(() => readStoredCounts(page).then(({ bodyCount }) => bodyCount), {
        timeout: 90_000,
        intervals: [1000],
      })
      .toBe(taskUrls.length);
    await expect
      .poll(() => readStoredCounts(page).then(({ memoShardCount }) => memoShardCount), {
        timeout: 30_000,
        intervals: [500],
      })
      .toBeGreaterThan(1);

    const client = await context.newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await installMeasurement(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('.console-tab', { hasText: 'Stories' })).toBeVisible();
    await page.locator('.console-tab', { hasText: 'Stories' }).click();
    await expect(page.locator('.console-story-list-row')).toHaveCount(
      PRODUCTION_SCALE_TASK_DETAIL.storyCount,
    );

    const clickPaintSamples: number[] = [];
    const storyName = 'Production scale story 33';
    for (let pressNumber = 0; pressNumber < PRESS_COUNT; pressNumber += 1) {
      clickPaintSamples.push(
        await measurePress(page, storyName, pressNumber),
      );
    }

    const measurement = await page.evaluate(() => {
      const state = window as unknown as {
        prefetchScanLongTasks: Array<{ startTime: number; duration: number }>;
        prefetchScanClicks: number[];
      };
      const longTasks = state.prefetchScanLongTasks;
      const scanStart = longTasks[0]?.startTime ?? Number.POSITIVE_INFINITY;
      const scanEnd = longTasks.reduce(
        (latest, task) => Math.max(latest, task.startTime + task.duration),
        0,
      );
      const clickTimes = state.prefetchScanClicks.slice(-PRESS_COUNT);
      return {
        scanLongestTaskMs: Math.max(...longTasks.map((task) => task.duration), 0),
        scanLongTaskTotalMs: longTasks.reduce(
          (total, task) => total + task.duration,
          0,
        ),
        clickCountDuringScan: clickTimes.filter(
          (time) => time >= scanStart && time <= scanEnd,
        ).length,
      };
    });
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
      scanLongTaskTotalMs: measurement.scanLongTaskTotalMs,
      itemCount: ITEM_COUNT,
      cpuThrottlingRate: 4,
    };
    console.log(`PREFETCH_SCAN_LATENCY ${JSON.stringify(result)}`);
    expect(measurement.clickCountDuringScan).toBe(PRESS_COUNT);
    expect(clickPaintSamples).toHaveLength(PRESS_COUNT);
    expect(measurement.scanLongestTaskMs).toBeLessThan(500);
  } finally {
    await harness.stop();
  }
});
