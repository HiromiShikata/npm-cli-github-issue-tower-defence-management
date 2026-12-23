import { expect, type Page, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const TASK_COUNT = 60;
const IMAGES_PER_TASK = 2;
const DOWN_MS = 21_000;
const REFETCH_DEADLINE_MS = 29_000;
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

const readStoredDetailAndImageCount = (
  page: Page,
  taskCount: number,
  imagesPerTask: number,
): Promise<number> =>
  page.evaluate(
    async ({ taskCount, imagesPerTask }) => {
      const apiCache = await caches.open('console-api-v1');
      const imageCache = await caches.open('console-image-v1');
      const apiKeys = await apiCache.keys();
      const imageKeys = await imageCache.keys();
      const detailKeys = apiKeys
        .map((request) => new URL(request.url))
        .filter((url) =>
          ['/api/itembody', '/api/comments'].includes(url.pathname),
        );
      const bodyTaskNumbers = new Set(
        detailKeys
          .filter((url) => url.pathname === '/api/itembody')
          .map((url) => url.searchParams.get('url') ?? '')
          .map((url) => url.match(/\/(?:issues|pull)\/(\d+)/)?.[1])
          .filter(
            (taskNumber): taskNumber is string => taskNumber !== undefined,
          ),
      );
      const commentTaskNumbers = new Set(
        detailKeys
          .filter((url) => url.pathname === '/api/comments')
          .map((url) => url.searchParams.get('url') ?? '')
          .map((url) => url.match(/\/(?:issues|pull)\/(\d+)/)?.[1])
          .filter(
            (taskNumber): taskNumber is string => taskNumber !== undefined,
          ),
      );
      const imageKeysByTask = new Map<string, Set<string>>();
      for (const request of imageKeys) {
        const requestUrl = new URL(request.url);
        const imageUrl =
          requestUrl.searchParams.get('url') ??
          (requestUrl.pathname === '/api/img' ? '' : requestUrl.href);
        const match = imageUrl.match(/priority-(\d+)-(\d+)$/);
        if (match === null) continue;
        const [, taskNumber, imageIndex] = match;
        const taskImages = imageKeysByTask.get(taskNumber) ?? new Set<string>();
        taskImages.add(imageIndex);
        imageKeysByTask.set(taskNumber, taskImages);
      }
      const everyTaskIsComplete = Array.from(
        { length: taskCount },
        (_, index) => String(4000 + index),
      ).every(
        (taskNumber) =>
          bodyTaskNumbers.has(taskNumber) &&
          commentTaskNumbers.has(taskNumber) &&
          Array.from({ length: imagesPerTask }, (_, index) =>
            String(index),
          ).every((imageIndex) =>
            imageKeysByTask.get(taskNumber)?.has(imageIndex),
          ),
      );
      return everyTaskIsComplete ? taskCount * (imagesPerTask + 2) : 0;
    },
    { taskCount, imagesPerTask },
  );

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
    const serverReachableAt = await harness.restart({ downMs: DOWN_MS });
    // 21,000 ms outage + 29,000 ms refetch window = 50,000 ms, within the 60,000 ms test timeout.
    const refetchDeadlineAt = serverReachableAt + REFETCH_DEADLINE_MS;
    await expect
      .poll(
        () => readStoredDetailAndImageCount(page, TASK_COUNT, IMAGES_PER_TASK),
        {
          timeout: Math.max(0, refetchDeadlineAt - Date.now()),
          intervals: [1000],
        },
      )
      .toBe(TASK_COUNT * (IMAGES_PER_TASK + 2));
  } finally {
    await harness.stop();
  }
});
