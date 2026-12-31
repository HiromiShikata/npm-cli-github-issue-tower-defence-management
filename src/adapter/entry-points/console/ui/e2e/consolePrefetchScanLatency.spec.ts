import { type CDPSession, expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eProductionScaleTaskDetailOptions,
  getConsoleE2eProductionScaleStoredDetails,
  getConsoleE2eProductionScaleTaskUrls,
  seedConsoleE2eStoredDetails,
  startConsoleE2eHarness,
} from './consoleTestHarness';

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
    imageBytes: 2_048,
    bodyBytes: 10_000,
    commentBytes: 10_000,
  };

const ITEM_COUNT =
  PRODUCTION_SCALE_TASK_DETAIL.openItemCount +
  PRODUCTION_SCALE_TASK_DETAIL.iceboxItemCount +
  PRODUCTION_SCALE_TASK_DETAIL.doneItemCount +
  PRODUCTION_SCALE_TASK_DETAIL.storyCount;
const PRESS_COUNT = 20;

const taskImageUrls = (taskUrls: string[]): string[] =>
  taskUrls.flatMap((taskUrl) => {
    const issueNumber = taskUrl.match(/\/(?:issues|pull)\/(\d+)$/)?.[1];
    if (issueNumber === undefined) {
      throw new Error(`Unexpected task URL: ${taskUrl}`);
    }
    return Array.from(
      { length: PRODUCTION_SCALE_TASK_DETAIL.imagesPerItem },
      (_, index) =>
        `https://github.com/user-attachments/assets/priority-${issueNumber}-${index}`,
    );
  });

const readStoredImageUrls = (page: Page): Promise<string[]> =>
  page.evaluate(async () => {
    const cache = await caches.open('console-image-v1');
    const keys = await cache.keys();
    return keys
      .map((request) => new URL(request.url))
      .filter((url) => url.pathname === '/api/img')
      .map((url) => url.searchParams.get('url'))
      .filter((url): url is string => url !== null);
  });

const readMemoShardCount = async (page: Page): Promise<number> =>
  page.evaluate(async () => {
    const cache = await caches.open('console-image-url-memo-v1');
    const keys = await cache.keys();
    return keys.filter((request) =>
      request.url.includes('console-image-url-memo-v1-shard-'),
    ).length;
  });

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

const installReloadMeasurement = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    const state = window as unknown as {
      prefetchReloadLongTasks: Array<{ startTime: number; duration: number }>;
      prefetchReloadObserver: PerformanceObserver;
      reloadScanCacheReadUrls: Array<{ url: string; time: number }>;
    };
    state.reloadScanCacheReadUrls = [];
    const originalMatch = Cache.prototype.match;
    Cache.prototype.match = function (...args) {
      state.reloadScanCacheReadUrls.push({
        url: new URL(
          args[0] instanceof Request ? args[0].url : String(args[0]),
          location.href,
        ).href,
        time: performance.now(),
      });
      return originalMatch.apply(this, args);
    };
    state.prefetchReloadLongTasks = [];
    state.prefetchReloadObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        state.prefetchReloadLongTasks.push({
          startTime: entry.startTime,
          duration: entry.duration,
        });
      }
    });
    state.prefetchReloadObserver.observe({ type: 'longtask', buffered: true });
  });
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

type PerformanceMetrics = {
  scriptDurationMs: number;
  taskDurationMs: number;
};

const readPerformanceMetrics = async (
  client: CDPSession,
): Promise<PerformanceMetrics> => {
  const response = await client.send('Performance.getMetrics');
  const metrics = new Map(
    response.metrics.map((metric) => [metric.name, metric.value]),
  );
  return {
    scriptDurationMs: (metrics.get('ScriptDuration') ?? 0) * 1000,
    taskDurationMs: (metrics.get('TaskDuration') ?? 0) * 1000,
  };
};

const readPageMeasurement = async (page: Page, pressCount: number) =>
  page.evaluate((count) => {
    const state = window as unknown as {
      prefetchScanLongTasks: Array<{ startTime: number; duration: number }>;
      prefetchScanClicks: number[];
      prefetchScanObserver: PerformanceObserver;
      prefetchReloadLongTasks: Array<{ startTime: number; duration: number }>;
      prefetchReloadObserver: PerformanceObserver;
    };
    state.prefetchScanObserver.disconnect();
    state.prefetchReloadObserver.disconnect();
    const longTasks = state.prefetchScanLongTasks;
    const reloadLongTasks = state.prefetchReloadLongTasks;
    const scanStart = longTasks[0]?.startTime ?? Number.POSITIVE_INFINITY;
    const scanEnd = longTasks.reduce(
      (latest, task) => Math.max(latest, task.startTime + task.duration),
      0,
    );
    const clickTimes = state.prefetchScanClicks.slice(-count);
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
      longestTaskSinceReloadMs: Math.max(
        ...reloadLongTasks.map((task) => task.duration),
        0,
      ),
      longTaskTotalSinceReloadMs: reloadLongTasks.reduce(
        (total, task) => total + task.duration,
        0,
      ),
    };
  }, pressCount);

const readMeasurementAfterScanSettles = async (
  page: Page,
  client: CDPSession,
  baseline: PerformanceMetrics,
  observationStartedAt: number,
) => {
  await page.evaluate(
    async ({ taskUrls, observationStartedAt }) => {
      const state = window as unknown as {
        reloadScanCacheReadUrls: Array<{ url: string; time: number }>;
      };
      const unreadTaskUrls = new Set(taskUrls);
      let examinedCount = 0;
      while (true) {
        const cacheReads = state.reloadScanCacheReadUrls;
        for (; examinedCount < cacheReads.length; examinedCount += 1) {
          const readUrl = new URL(cacheReads[examinedCount].url);
          readUrl.pathname === '/api/itembody' &&
            unreadTaskUrls.delete(readUrl.searchParams.get('url') ?? '');
        }
        const lastCacheRead = cacheReads.at(-1);
        if (
          (unreadTaskUrls.size === 0 &&
            lastCacheRead !== undefined &&
            performance.now() - lastCacheRead.time >= 3_000) ||
          Date.now() - observationStartedAt >= 30_000
        ) {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    },
    {
      taskUrls: getConsoleE2eProductionScaleTaskUrls(
        PRODUCTION_SCALE_TASK_DETAIL,
      ),
      observationStartedAt,
    },
  );
  const cacheReadCounts = await page.evaluate((taskUrls) => {
    const state = window as unknown as {
      reloadScanCacheReadUrls: Array<{ url: string; time: number }>;
    };
    const cacheReads = state.reloadScanCacheReadUrls ?? [];
    const bodyUrls = new Set(
      cacheReads
        .filter((entry) =>
          new URL(entry.url).pathname.endsWith('/api/itembody'),
        )
        .map((entry) => new URL(entry.url).searchParams.get('url'))
        .filter((url): url is string => url !== null),
    );
    return {
      total: cacheReads.length,
      bodyUrls: bodyUrls.size,
      seededTaskUrlCount: taskUrls.length,
    };
  }, getConsoleE2eProductionScaleTaskUrls(PRODUCTION_SCALE_TASK_DETAIL));
  console.log(
    `reload scan cache reads=${cacheReadCounts.total} bodyUrls=${cacheReadCounts.bodyUrls} seededTaskUrls=${cacheReadCounts.seededTaskUrlCount}`,
  );
  const previousMetrics = await readPerformanceMetrics(client);
  const measurement = await readPageMeasurement(page, PRESS_COUNT);
  return {
    ...measurement,
    scriptDurationMs: Math.max(
      previousMetrics.scriptDurationMs - baseline.scriptDurationMs,
      0,
    ),
    taskDurationMs: Math.max(
      previousMetrics.taskDurationMs - baseline.taskDurationMs,
      0,
    ),
    settleWindowMs: Date.now() - observationStartedAt,
  };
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
    const seedingPageUrl = new URL('/e2e-seeding', harness.appRootUrl).href;
    await page.route(seedingPageUrl, (route) =>
      route.fulfill({ contentType: 'text/html', body: '' }),
    );
    await page.goto(seedingPageUrl);
    const imageUrls = taskImageUrls(taskUrls);
    await seedConsoleE2eStoredDetails(
      page,
      getConsoleE2eProductionScaleStoredDetails(PRODUCTION_SCALE_TASK_DETAIL),
      imageUrls,
      PRODUCTION_SCALE_TASK_DETAIL.imageBytes,
    );
    await page.goto(harness.appRootUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => navigator.serviceWorker.controller !== null,
    );
    const storedImageCount = (await readStoredImageUrls(page)).length;

    const client = await context.newCDPSession(page);
    await client.send('Performance.enable');
    await readPerformanceMetrics(client);
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.reload({ waitUntil: 'commit' });
    await page.waitForFunction(
      () => navigator.serviceWorker.controller !== null,
    );
    const memoShardCountBeforeMeasuredReload = await readMemoShardCount(page);
    await installReloadMeasurement(page);
    await page.reload({ waitUntil: 'commit' });
    const observationStartedAt = Date.now();
    const afterReloadMetrics = await readPerformanceMetrics(client);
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

    const measurement = await readMeasurementAfterScanSettles(
      page,
      client,
      afterReloadMetrics,
      observationStartedAt,
    );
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
      storedImageCount,
      longestTaskSinceReloadMs: measurement.longestTaskSinceReloadMs,
      longTaskTotalSinceReloadMs: measurement.longTaskTotalSinceReloadMs,
      scriptDurationMs: measurement.scriptDurationMs,
      taskDurationMs: measurement.taskDurationMs,
      settleWindowMs: measurement.settleWindowMs,
      memoShardCountBeforeMeasuredReload,
      itemCount: ITEM_COUNT,
      cpuThrottlingRate: 4,
    };
    console.log(`PREFETCH_SCAN_LATENCY ${JSON.stringify(result)}`);
    expect(clickPaintSamples).toHaveLength(PRESS_COUNT);
    expect(pressResults.map((result) => result.reordered)).toEqual(
      Array.from({ length: PRESS_COUNT }, () => true),
    );
    expect(storedImageCount).toBeGreaterThan(1000);
    expect(measurement.scanLongestTaskMs).toBeLessThan(500);
    expect(result.clickMedianMs).toBeLessThan(100);
  } finally {
    await harness.stop();
  }
});
