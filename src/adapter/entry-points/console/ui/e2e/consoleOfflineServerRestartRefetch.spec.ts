import { expect, type Page, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const TASK_COUNT = 60;
const IMAGES_PER_TASK = 2;
const DOWN_MS = 21_000;
const REFETCH_DEADLINE_MS = 60_000;
const IMAGE_DELAY_MS = 250;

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

const readStoredDetailAndImageCount = (page: Page): Promise<number> =>
  page.evaluate(async () => {
    const apiCache = await caches.open('console-api-v1');
    const imageCache = await caches.open('console-image-v1');
    const apiKeys = await apiCache.keys();
    const imageKeys = await imageCache.keys();
    const stored = new Set(
      apiKeys
        .map((request) => new URL(request.url))
        .filter((url) =>
          ['/api/itembody', '/api/comments'].includes(url.pathname),
        )
        .map((url) => `${url.pathname}:${url.searchParams.get('url')}`),
    );
    return (
      new Set(
        [...stored, ...imageKeys.map((request) => new URL(request.url).href)],
      ).size
    );
  });

test('fetches again every image and detail that failed while the console server restarted', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    openedItemPriorityLoad: {
      itemCount: TASK_COUNT,
      bodyDelayMs: 100,
      commentDelayMs: 100,
      imagesPerItem: IMAGES_PER_TASK,
      imageDelayMs: IMAGE_DELAY_MS,
      imageBytes: 2048,
    },
  });
  try {
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    await new Promise((resolve) => setTimeout(resolve, IMAGE_DELAY_MS / 2));
    await harness.restart({ downMs: DOWN_MS });
    await expect
      .poll(() => readStoredDetailAndImageCount(page), {
        timeout: REFETCH_DEADLINE_MS,
        intervals: [1000],
      })
      .toBe(TASK_COUNT * (IMAGES_PER_TASK + 2));
  } finally {
    await harness.stop();
  }
});
