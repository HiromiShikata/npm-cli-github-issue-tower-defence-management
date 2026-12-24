import { devices, expect, test, type Page } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const IMAGE_CACHE_NAME = 'console-image-v1';
const ITEM_COUNT = 3;
const IMAGES_PER_ITEM = 1;
const COMMENT_IMAGE_URL =
  'https://github.com/user-attachments/assets/comment-4000-0';

test.use({ ...devices['Pixel 7'] });

const readCachedImageUrls = (page: Page, expectedUrls: string[]) =>
  page.evaluate(
    async ({ cacheName, expectedUrls }) => {
      const cache = await caches.open(cacheName);
      return (await cache.keys()).filter((request) => {
        const url = new URL(request.url).searchParams.get('url');
        return url !== null && expectedUrls.includes(url);
      }).length;
    },
    { cacheName: IMAGE_CACHE_NAME, expectedUrls },
  );

const waitForImageTiming = (page: Page, selector: string): Promise<number> =>
  page.evaluate((imageSelector) => {
    const clickAt = (window as Window & { clickAt?: number }).clickAt;
    if (clickAt === undefined) throw new Error('image click was not recorded');
    return new Promise<number>((resolve) => {
      const observer = new MutationObserver(() => observeImage());
      const observeImage = (): void => {
        const image = document.querySelector<HTMLImageElement>(imageSelector);
        if (image === null) return;
        const complete = (): void => {
          observer.disconnect();
          resolve(performance.now() - clickAt);
        };
        if (image.complete) complete();
        else image.addEventListener('load', complete, { once: true });
      };
      observer.observe(document, { childList: true, subtree: true });
      observeImage();
    });
  }, selector);

test('shows cached detail and comment images within 200ms of reveal after reload', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const harness = await startConsoleE2eHarness({
    openedItemPriorityLoad: {
      itemCount: ITEM_COUNT,
      backgroundTabItemCount: 0,
      commentDelayMs: 3000,
      bodyDelayMs: 3000,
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
    let attachmentKindRequests = 0;
    await page.addInitScript(() => {
      const state = window as Window & {
        clickAt?: number;
        loadingFrameSeen?: boolean;
      };
      state.loadingFrameSeen = false;
      document.addEventListener(
        'click',
        (event) => {
          const target = event.target;
          if (
            target instanceof Element &&
            (target.closest('.console-item-row') !== null ||
              target.closest('.console-panel-toggle') !== null)
          ) {
            state.clickAt = event.timeStamp;
          }
        },
        true,
      );
      new MutationObserver(() => {
        if (document.querySelector('.console-markdown-image-frame') !== null) {
          state.loadingFrameSeen = true;
        }
      }).observe(document, {
        childList: true,
        subtree: true,
        attributes: true,
      });
    });
    await page.route('**/api/attachment-kind**', async (route) => {
      attachmentKindRequests += 1;
      await page.waitForTimeout(3000);
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ kind: 'image' }),
      });
    });
    await page.goto(harness.appUrl);
    await expect(page.locator('.console-item-row').first()).toBeVisible();
    const itemImageUrl =
      'https://github.com/user-attachments/assets/priority-4000-0';
    await expect
      .poll(
        () => readCachedImageUrls(page, [itemImageUrl, COMMENT_IMAGE_URL]),
        {
          timeout: 90_000,
        },
      )
      .toBe(2);

    const storedRequests = harness.loadStats().consoleServerRequestsByPath;
    const storedAttachmentKindRequests = attachmentKindRequests;
    const storedItemBodyRequests = storedRequests['/api/itembody'] ?? 0;
    const storedCommentRequests = storedRequests['/api/comments'] ?? 0;

    await page.reload();
    await expect(page.locator('.console-item-row').first()).toBeVisible();
    await expect
      .poll(() => harness.loadStats().consoleServerRequestsByPath)
      .toEqual(
        expect.objectContaining({
          '/api/attachment-kind': storedAttachmentKindRequests,
          '/api/itembody': storedItemBodyRequests,
          '/api/comments': storedCommentRequests,
        }),
      );
    expect(attachmentKindRequests).toBe(storedAttachmentKindRequests);

    const mediaRequestsBeforeReveal =
      harness.loadStats().consoleServerRequestsByPath['/api/media'] ?? 0;
    await page.evaluate(() => {
      (window as Window & { loadingFrameSeen?: boolean }).loadingFrameSeen =
        false;
    });
    await page
      .locator('.console-item-row', { hasText: 'Priority issue 1' })
      .first()
      .click();
    const commentElapsedMs = await waitForImageTiming(
      page,
      '.console-comment img',
    );

    await page
      .locator('.console-panel-toggle', { hasText: 'Description' })
      .click();
    const detailElapsedMs = await waitForImageTiming(
      page,
      '.console-panel img',
    );
    const loadingFrameSeen = await page.evaluate(
      () =>
        (window as Window & { loadingFrameSeen?: boolean }).loadingFrameSeen,
    );
    await page.evaluate(
      ({ commentElapsedMs, detailElapsedMs }) =>
        console.log({ commentElapsedMs, detailElapsedMs }),
      { commentElapsedMs, detailElapsedMs },
    );
    expect(loadingFrameSeen).toBe(false);
    expect(commentElapsedMs).toBeLessThanOrEqual(200);
    expect(detailElapsedMs).toBeLessThanOrEqual(200);
    expect(
      harness.loadStats().consoleServerRequestsByPath['/api/media'] ?? 0,
    ).toBe(mediaRequestsBeforeReveal);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await harness.stop();
  }
});
