import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eProductionScaleTaskDetailOptions,
  getConsoleE2eProductionScaleTaskUrls,
  startConsoleE2eHarness,
} from './consoleTestHarness';
import {
  cpuSecondsBetween,
  sampleProcessTree,
  startPageProfile,
  stopPageProfile,
  writeCpuWindow,
} from './imageStoreProfile.measure';

const LATENCY_SCALE = 11.5;
const STORE_WINDOW_MS = (10 * 60 * 1000) / LATENCY_SCALE;
const PRODUCTION_SCALE_TASK_DETAIL: ConsoleE2eProductionScaleTaskDetailOptions =
  {
    openItemCount: 405,
    iceboxItemCount: 484,
    doneItemCount: 387,
    storyCount: 48,
    imagesPerItem: 3,
    bodyDelayMs: Math.round(285 / LATENCY_SCALE),
    commentDelayMs: Math.round(242 / LATENCY_SCALE),
    imageDelayMs: Math.round(239 / LATENCY_SCALE),
    imageBytes: 2048,
  };

const waitForServiceWorkerControl = (page: Page) =>
  page.waitForFunction(
    async () => {
      const registration = await navigator.serviceWorker.ready;
      return (
        registration.active !== null &&
        navigator.serviceWorker.controller !== null
      );
    },
    { timeout: 10_000 },
  );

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

test('stores every image of 1,324 production-sized tasks within the 10-minute window online', async ({
  page,
}, testInfo) => {
  const testStartedAt = Date.now();
  const taskUrls = getConsoleE2eProductionScaleTaskUrls(
    PRODUCTION_SCALE_TASK_DETAIL,
  );
  const imageUrls = taskImageUrls(taskUrls);
  const harness = await startConsoleE2eHarness({
    productionScaleTaskDetail: PRODUCTION_SCALE_TASK_DETAIL,
  });
  const pageProfile = await startPageProfile(page);
  try {
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    const cpuBefore = sampleProcessTree(process.pid);
    const windowStartedAt = Date.now();
    const storePollTimeoutMs = Math.min(
      STORE_WINDOW_MS,
      Math.max(0, testInfo.timeout - (Date.now() - testStartedAt)),
    );
    const storeDeadlineMs = Date.now() + storePollTimeoutMs;
    await expect
      .poll(() => harness.loadStats().githubImageFetches, {
        timeout: storePollTimeoutMs,
        intervals: [1000],
      })
      .toBeGreaterThanOrEqual(imageUrls.length);
    await expect
      .poll(
        async () => {
          const storedImageUrls = new Set(await readStoredImageUrls(page));
          return imageUrls.filter((url) => storedImageUrls.has(url)).length;
        },
        {
          timeout: Math.max(0, storeDeadlineMs - Date.now()),
          intervals: [250],
        },
      )
      .toBe(imageUrls.length);
    const windowSeconds = (Date.now() - windowStartedAt) / 1000;
    writeCpuWindow(`cpu-${testInfo.workerIndex}`, [
      { pid: -1, type: 'window-seconds', cpuSeconds: windowSeconds },
      ...cpuSecondsBetween(cpuBefore, sampleProcessTree(process.pid)),
    ]);
  } finally {
    await stopPageProfile(pageProfile, `page-${testInfo.workerIndex}`);
    console.log(
      `console-load ${JSON.stringify({ imageCount: imageUrls.length, ...harness.loadStats() })}`,
    );
    await harness.stop();
  }
});
