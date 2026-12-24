import { devices, expect, type Page, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const IMAGE_CACHE_NAME = 'console-image-v1';
const ITEM_COUNT = 3;
const IMAGES_PER_ITEM = 10;
const OPENED_ITEM_NUMBER = 4000;
const BODY_DELAY_MS = 700;
const COMMENT_DELAY_MS = 600;
const CACHE_STABLE_FOR_MS = 4000;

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

const waitForImageCacheToSettle = async (
  page: Page,
  requiredUrls: string[],
): Promise<void> => {
  let previousCount = -1;
  let stableSince = Date.now();
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const cached = await readCachedImageUrls(page);
    if (cached.length !== previousCount) {
      previousCount = cached.length;
      stableSince = Date.now();
    } else if (
      Date.now() - stableSince > CACHE_STABLE_FOR_MS &&
      requiredUrls.every((url) => cached.includes(url))
    ) {
      return;
    }
    await page.waitForTimeout(500);
  }
  throw new Error('the image cache did not settle');
};

test('shows cached detail images without a loading frame on open after reload', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const harness = await startConsoleE2eHarness({
    openedItemPriorityLoad: {
      itemCount: ITEM_COUNT,
      backgroundTabItemCount: 0,
      commentDelayMs: COMMENT_DELAY_MS,
      bodyDelayMs: BODY_DELAY_MS,
      imagesPerItem: IMAGES_PER_ITEM,
      imageDelayMs: 5,
    },
  });
  try {
    await page.addInitScript(() => {
      const frameWindow = window as Window & { loadingFrameSeen?: boolean };
      frameWindow.loadingFrameSeen = false;
      new MutationObserver(() => {
        if (document.querySelector('.console-markdown-image-frame') !== null) {
          frameWindow.loadingFrameSeen = true;
        }
      }).observe(document, {
        childList: true,
        subtree: true,
        attributes: true,
      });
    });
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    await expect(page.locator('.console-item-row').first()).toBeVisible();
    const itemImageUrls = Array.from(
      { length: IMAGES_PER_ITEM },
      (_, imageIndex) =>
        `https://github.com/user-attachments/assets/priority-${OPENED_ITEM_NUMBER}-${imageIndex}`,
    );
    await waitForImageCacheToSettle(page, itemImageUrls);

    await page.reload();
    await waitForServiceWorkerControl(page);
    await expect(page.locator('.console-item-row').first()).toBeVisible();

    await page.evaluate(() => {
      (window as Window & { loadingFrameSeen?: boolean }).loadingFrameSeen =
        false;
    });
    const startedAt = Date.now();
    await page
      .locator('.console-item-row', { hasText: 'Priority issue 1' })
      .first()
      .click();
    await page
      .locator('.console-detail button', { hasText: 'Description' })
      .first()
      .click();
    await page.waitForFunction(
      (expectedImageCount) => {
        const images = Array.from(
          document.querySelectorAll<HTMLImageElement>('.console-detail img'),
        );
        return (
          images.length >= expectedImageCount &&
          images.every((image) => image.complete && image.naturalWidth > 0) &&
          document.querySelectorAll('.console-markdown-image-frame').length ===
            0
        );
      },
      IMAGES_PER_ITEM,
      { timeout: 15_000 },
    );
    const elapsedMs = Date.now() - startedAt;
    const loadingFrameSeen = await page.evaluate(
      () =>
        (window as Window & { loadingFrameSeen?: boolean }).loadingFrameSeen ===
        true,
    );
    console.log(`DETAIL_IMAGES_VISIBLE_MS=${elapsedMs}`);
    console.log(`DETAIL_LOADING_FRAME_SEEN=${loadingFrameSeen}`);
    expect(loadingFrameSeen).toBe(false);
    expect(elapsedMs).toBeLessThan(2000);
  } finally {
    await harness.stop();
  }
});
