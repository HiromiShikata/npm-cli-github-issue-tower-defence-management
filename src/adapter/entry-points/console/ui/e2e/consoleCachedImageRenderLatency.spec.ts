import { devices, expect, type Page, test } from '@playwright/test';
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

const readCachedDetailCopyCount = (page: Page, expectedUrls: string[]) =>
  page.evaluate(async (urls) => {
    const cache = await caches.open('console-api-v1');
    const keys = urls.flatMap((url) => [
      `/api/itembody?url=${encodeURIComponent(url)}`,
      `/api/comments?url=${encodeURIComponent(url)}`,
    ]);
    return (await Promise.all(keys.map((key) => cache.match(key)))).filter(
      (response) => response !== undefined,
    ).length;
  }, expectedUrls);

const waitForImageTiming = (
  page: Page,
  scope: 'comment' | 'detail',
): Promise<number> =>
  page
    .waitForFunction(
      (name) =>
        (window as Window & { imageTimings?: Record<string, number> })
          .imageTimings?.[name],
      scope,
    )
    .then(async (handle) => Number(await handle.jsonValue()));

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
        imageTimings?: Record<string, number>;
      };
      state.loadingFrameSeen = false;
      state.imageTimings = {};
      const recordImageTimings = (): void => {
        const clickAt = state.clickAt;
        if (clickAt === undefined) return;
        const selectors = {
          comment: '.console-comment img',
          detail: '.console-detail-body > .console-panel:first-of-type img',
        };
        Object.entries(selectors).forEach(([name, selector]) => {
          const image = document.querySelector<HTMLImageElement>(selector);
          if (image?.complete && image.naturalWidth > 0) {
            state.imageTimings ??= {};
            state.imageTimings[name] ??= performance.now() - clickAt;
          }
        });
      };
      document.addEventListener('load', recordImageTimings, true);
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
            state.imageTimings = {};
          }
        },
        true,
      );
      new MutationObserver(() => {
        recordImageTimings();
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

    const detailUrls = [4000, 4001, 4002].map(
      (issueNumber) =>
        `https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/${issueNumber}`,
    );
    await expect
      .poll(() => readCachedDetailCopyCount(page, detailUrls), {
        timeout: 90_000,
      })
      .toBe(detailUrls.length * 2);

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
    const commentElapsedMs = await waitForImageTiming(page, 'comment');

    await page
      .locator('.console-panel-toggle', { hasText: 'Description' })
      .click();
    const detailElapsedMs = await waitForImageTiming(page, 'detail');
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
