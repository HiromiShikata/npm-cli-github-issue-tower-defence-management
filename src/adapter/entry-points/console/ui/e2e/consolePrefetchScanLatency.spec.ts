import { type CDPSession, expect, type Page, test } from '@playwright/test';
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
    imageBytes: 2_048,
    bodyBytes: 20_000,
    commentBytes: 20_000,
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

const waitForScriptDurationToSettle = async (
  client: CDPSession,
): Promise<void> => {
  const deadline = Date.now() + 60_000;
  let previousMetrics = await readPerformanceMetrics(client);
  let unchangedSince = Date.now();
  while (Date.now() < deadline && Date.now() - unchangedSince < 3_000) {
    await new Promise<void>((resolve) => setTimeout(resolve, 250));
    const currentMetrics = await readPerformanceMetrics(client);
    unchangedSince =
      currentMetrics.scriptDurationMs > previousMetrics.scriptDurationMs
        ? Date.now()
        : unchangedSince;
    previousMetrics = currentMetrics;
  }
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
) => {
  const settleStartedAt = Date.now();
  const deadline = settleStartedAt + 60_000;
  let previousMetrics = await readPerformanceMetrics(client);
  let unchangedSince = settleStartedAt;
  while (Date.now() < deadline && Date.now() - unchangedSince < 3_000) {
    await new Promise<void>((resolve) => setTimeout(resolve, 250));
    const currentMetrics = await readPerformanceMetrics(client);
    unchangedSince =
      currentMetrics.scriptDurationMs > previousMetrics.scriptDurationMs
        ? Date.now()
        : unchangedSince;
    previousMetrics = currentMetrics;
  }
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
    settleWindowMs: Date.now() - settleStartedAt,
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
    const imageUrls = taskImageUrls(taskUrls);
    await expect
      .poll(
        async () => {
          const storedImageUrls = new Set(await readStoredImageUrls(page));
          return imageUrls.filter((url) => storedImageUrls.has(url)).length;
        },
        { timeout: 90_000, intervals: [1000] },
      )
      .toBe(imageUrls.length);
    await waitForCacheKeyCountToStabilize(page, 'console-image-v1');
    const storedImageCount = (await readStoredImageUrls(page)).length;

    const client = await context.newCDPSession(page);
    await client.send('Performance.enable');
    await readPerformanceMetrics(client);
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.reload({ waitUntil: 'commit' });
    await page.waitForFunction(
      () => navigator.serviceWorker.controller !== null,
      undefined,
      { timeout: 10_000 },
    );
    await waitForCacheKeyCountToStabilize(page, 'console-image-url-memo-v1');
    await waitForScriptDurationToSettle(client);
    const memoShardCountBeforeMeasuredReload = await readMemoShardCount(page);
    await installReloadMeasurement(page);
    await page.reload({ waitUntil: 'commit' });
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
