import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eProductionScaleTaskDetailOptions,
  getConsoleE2eProductionScaleTaskUrls,
  startConsoleE2eHarness,
} from './consoleTestHarness';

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
  try {
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    // 60,000 ms timeout - goto/SW time leaves the poll at the remaining budget; 52,173.9 ms remains the production-scale window.
    const storePollTimeoutMs = Math.min(
      STORE_WINDOW_MS,
      Math.max(0, testInfo.timeout - (Date.now() - testStartedAt)),
    );
    await expect
      .poll(
        async () => {
          const storedImageUrls = new Set(await readStoredImageUrls(page));
          return imageUrls.filter((url) => storedImageUrls.has(url)).length;
        },
        { timeout: storePollTimeoutMs, intervals: [1000] },
      )
      .toBe(imageUrls.length);
    console.log(
      `console-load ${JSON.stringify({ imageCount: imageUrls.length, ...harness.loadStats() })}`,
    );
  } finally {
    await harness.stop();
  }
});
