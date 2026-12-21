import { devices, expect, type Page, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const DISPLAYED_TAB_ITEM_COUNT = 30;
const BACKGROUND_TAB_ITEM_COUNT = 100;
const IMAGES_PER_ITEM = 4;
const IMAGE_CACHE_NAME = 'console-image-v1';
const IMAGE_RENDER_BUDGET_MS = 500;
const CACHE_STABLE_FOR_MS = 4000;
const OPENED_ITEM_NUMBER = 4020;

test.use({ ...devices['Pixel 7'] });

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

const readCachedImageUrls = (page: Page): Promise<string[]> =>
  page.evaluate(async (cacheName) => {
    const cache = await caches.open(cacheName);
    const requests = await cache.keys();
    return requests.map((request) =>
      decodeURIComponent(new URL(request.url).searchParams.get('url') ?? ''),
    );
  }, IMAGE_CACHE_NAME);

// Waits until every displayed-tab image is cached and the cache count has
// stopped growing. A count that is merely stable is not enough: the prefetch
// of the displayed tab can wait behind the priority gate for longer than
// CACHE_STABLE_FOR_MS on a loaded runner.
const waitForImageCacheToSettle = async (
  page: Page,
  requiredUrls: string[],
): Promise<string[]> => {
  let previousCount = -1;
  let stableSince = Date.now();
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const cached = await readCachedImageUrls(page);
    if (cached.length !== previousCount) {
      previousCount = cached.length;
      stableSince = Date.now();
    } else if (
      cached.length > 0 &&
      Date.now() - stableSince > CACHE_STABLE_FOR_MS &&
      requiredUrls.every((url) => cached.includes(url))
    ) {
      return cached;
    }
    await page.waitForTimeout(500);
  }
  throw new Error('the image cache did not settle');
};

test('keeps every image of the displayed tab cached while background tabs prefetch more than 300 images', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const harness = await startConsoleE2eHarness({
    openedItemPriorityLoad: {
      itemCount: DISPLAYED_TAB_ITEM_COUNT,
      backgroundTabItemCount: BACKGROUND_TAB_ITEM_COUNT,
      commentDelayMs: 0,
      bodyDelayMs: 0,
      imagesPerItem: IMAGES_PER_ITEM,
      imageDelayMs: 5,
    },
  });
  try {
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    await expect(page.locator('.console-item-row').first()).toBeVisible();

    const displayedTabImageUrls = Array.from(
      { length: DISPLAYED_TAB_ITEM_COUNT },
      (_, itemIndex) =>
        Array.from(
          { length: IMAGES_PER_ITEM },
          (_, imageIndex) =>
            `https://github.com/user-attachments/assets/priority-${4000 + itemIndex}-${imageIndex}`,
        ),
    ).flat();
    const cachedImageUrls = await waitForImageCacheToSettle(
      page,
      displayedTabImageUrls,
    );

    const cachedImageUrlSet = new Set(cachedImageUrls);
    expect(
      displayedTabImageUrls.filter((url) => !cachedImageUrlSet.has(url)),
    ).toEqual([]);
    expect(cachedImageUrls.length).toBeLessThanOrEqual(1000);

    let imageNetworkRequests = 0;
    await page.context().route('**/api/img**', (route) => {
      imageNetworkRequests += 1;
      return route.abort();
    });
    await page
      .locator('.console-item-row', {
        hasText: `Priority issue ${OPENED_ITEM_NUMBER - 4000 + 1}`,
      })
      .first()
      .click();
    await page
      .locator('.console-detail')
      .getByText('Description', { exact: true })
      .click();
    await page.waitForFunction(
      (expectedImageCount) => {
        const images = Array.from(
          document.querySelectorAll<HTMLImageElement>('.console-detail img'),
        );
        return (
          images.length >= expectedImageCount &&
          images.every((image) => image.complete && image.naturalWidth > 0)
        );
      },
      IMAGES_PER_ITEM,
      { timeout: IMAGE_RENDER_BUDGET_MS },
    );
    expect(imageNetworkRequests).toBe(0);
  } finally {
    await harness.stop();
  }
});
