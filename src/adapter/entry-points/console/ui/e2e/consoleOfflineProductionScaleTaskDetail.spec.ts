import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eProductionScaleTaskDetailOptions,
  getConsoleE2eProductionScaleTaskUrls,
  startConsoleE2eHarness,
} from './consoleTestHarness';

// Production measurement on 2.273.14: 1,266 prefetch targets, a task body
// median of 0.285 s, a comments median of 0.242 s and an image median of 0.239 s,
// with about 6 images per task, and 10 minutes online before the network is cut.
// This scenario runs every latency at one tenth of production and the window at
// one tenth of 10 minutes, so the ratio between task-detail work, image work and
// the window matches production.
// Two images per task (production has about six) keep the image prefetch
// competing for the two speculative slots while leaving fewer serialized
// requests per task, so the window keeps margin on a loaded CI runner. With one
// image the pre-fix gate also passed, so the scenario would not detect the
// regression; with two it failed 3 of 3 runs on the pre-fix gate.
const LATENCY_SCALE = 11.5;
const PRODUCTION_STORE_WINDOW_MS = 10 * 60 * 1000;
const STORE_WINDOW_MS = PRODUCTION_STORE_WINDOW_MS / LATENCY_SCALE;
const PRODUCTION_SCALE_TASK_DETAIL: ConsoleE2eProductionScaleTaskDetailOptions =
  {
    openItemCount: 405,
    iceboxItemCount: 484,
    doneItemCount: 387,
    storyCount: 48,
    imagesPerItem: 2,
    bodyDelayMs: Math.round(285 / LATENCY_SCALE),
    commentDelayMs: Math.round(242 / LATENCY_SCALE),
    imageDelayMs: Math.round(239 / LATENCY_SCALE),
    imageBytes: 2048,
  };
const MINIMUM_TARGET_COUNT = 1266;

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

const readDetailCacheUrls = (page: Page, endpoint: string): Promise<string[]> =>
  page.evaluate(async (endpoint) => {
    const cache = await caches.open('console-api-v1');
    const keys = await cache.keys();
    return keys
      .filter((request) => new URL(request.url).pathname.endsWith(endpoint))
      .map((request) => new URL(request.url).searchParams.get('url'))
      .filter((url): url is string => url !== null);
  }, endpoint);

test('stores the body and every comment of 1,324 production-sized tasks within the 10-minute window online', async ({
  page,
}) => {
  const taskUrls = getConsoleE2eProductionScaleTaskUrls(
    PRODUCTION_SCALE_TASK_DETAIL,
  );
  expect(taskUrls.length).toBeGreaterThanOrEqual(MINIMUM_TARGET_COUNT);
  const harness = await startConsoleE2eHarness({
    productionScaleTaskDetail: PRODUCTION_SCALE_TASK_DETAIL,
  });
  try {
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    await expect
      .poll(
        async () => {
          const bodyUrls = new Set(
            await readDetailCacheUrls(page, '/api/itembody'),
          );
          const commentUrls = new Set(
            await readDetailCacheUrls(page, '/api/comments'),
          );
          return taskUrls.filter(
            (url) => bodyUrls.has(url) && commentUrls.has(url),
          ).length;
        },
        { timeout: STORE_WINDOW_MS, intervals: [1000] },
      )
      .toBe(taskUrls.length);
  } finally {
    await harness.stop();
  }
});
