import { devices, expect, type Page, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const IMAGE_CACHE_NAME = 'console-image-v1';
const ITEM_COUNT = 3;
const IMAGES_PER_ITEM = 2;
const OPENED_ITEM_NUMBER = 4000;
const BODY_DELAY_MS = 3000;
const COMMENT_DELAY_MS = 3000;
const CACHE_STABLE_FOR_MS = 4000;
const COMMENT_IMAGE_URL =
  'https://github.com/user-attachments/assets/comment-4000-0';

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

test('shows cached detail and comment images within 200ms of reveal after reload', async ({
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
    getIssueOrPullRequestComments: async () => [
      {
        id: 1,
        author: 'fixture',
        body: `![comment](<${COMMENT_IMAGE_URL}>)`,
        createdAt: new Date('2026-06-18T00:00:00.000Z'),
      },
    ],
  });
  try {
    await page.addInitScript(() => {
      const frameWindow = window as Window & {
        loadingFrameSeen?: boolean;
        mediaRevealAt?: number;
      };
      frameWindow.loadingFrameSeen = false;
      document.addEventListener(
        'click',
        (event) => {
          const target = event.target;
          if (
            target instanceof Element &&
            (target.closest('.console-detail button') !== null ||
              target.closest('.console-comment') !== null)
          ) {
            frameWindow.mediaRevealAt = performance.now();
          }
        },
        true,
      );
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
    await page.route('**/api/attachment-kind**', async (route) => {
      await page.waitForTimeout(3000);
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ kind: 'image' }),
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
    await waitForImageCacheToSettle(page, [
      ...itemImageUrls,
      COMMENT_IMAGE_URL,
    ]);

    await page.reload();
    await waitForServiceWorkerControl(page);
    await expect(page.locator('.console-item-row').first()).toBeVisible();

    await page.evaluate(() => {
      (window as Window & { loadingFrameSeen?: boolean }).loadingFrameSeen =
        false;
    });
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
        const state = window as Window & {
          mediaRevealAt?: number;
          mediaRevealElapsedMs?: number;
          loadingFrameSeen?: boolean;
        };
        const images = Array.from(
          document.querySelectorAll<HTMLImageElement>('.console-detail img'),
        );
        if (
          images.length >= expectedImageCount &&
          images.every((image) => image.complete && image.naturalWidth > 0) &&
          state.mediaRevealAt !== undefined
        ) {
          state.mediaRevealElapsedMs = performance.now() - state.mediaRevealAt;
          return true;
        }
        return false;
      },
      IMAGES_PER_ITEM,
      { timeout: 15_000 },
    );
    const detailElapsedMs = await page.evaluate(
      () =>
        (window as Window & { mediaRevealElapsedMs?: number })
          .mediaRevealElapsedMs,
    );
    await page.locator('.console-comment').first().click();
    await page.waitForFunction(() => {
      const state = window as Window & {
        mediaRevealAt?: number;
        mediaRevealElapsedMs?: number;
      };
      const image = document.querySelector<HTMLImageElement>(
        '.console-comment-body-expanded img',
      );
      if (
        image !== null &&
        image.complete &&
        image.naturalWidth > 0 &&
        state.mediaRevealAt !== undefined
      ) {
        state.mediaRevealElapsedMs = performance.now() - state.mediaRevealAt;
        return true;
      }
      return false;
    });
    const commentElapsedMs = await page.evaluate(() => {
      const state = window as Window & {
        mediaRevealElapsedMs?: number;
        loadingFrameSeen?: boolean;
      };
      return {
        elapsedMs: state.mediaRevealElapsedMs,
        loadingFrameSeen: state.loadingFrameSeen === true,
      };
    });
    expect(commentElapsedMs.loadingFrameSeen).toBe(false);
    expect(detailElapsedMs).toBeLessThanOrEqual(200);
    expect(commentElapsedMs.elapsedMs).toBeLessThanOrEqual(200);
  } finally {
    await harness.stop();
  }
});
