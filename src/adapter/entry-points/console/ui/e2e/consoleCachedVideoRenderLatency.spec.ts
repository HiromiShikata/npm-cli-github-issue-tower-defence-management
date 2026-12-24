import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const VIDEO_CACHE_NAME = 'console-image-v1';
const VIDEO_BODY_URL =
  'https://github.com/user-attachments/assets/cached-body-video';
const VIDEO_COMMENT_URL =
  'https://github.com/user-attachments/assets/cached-comment-video';
const ITEM_REPOSITORY =
  'HiromiShikata/npm-cli-github-issue-tower-defence-management';
const fixture = path.join(__dirname, 'fixtures', 'csp-sample.webm');

const readCachedVideoCount = (page: Page): Promise<number> =>
  page.evaluate(
    async ({ cacheName, repository, videoUrls }) => {
      const cache = await caches.open(cacheName);
      const requests = await cache.keys();
      return requests.filter((request) => {
        const requestUrl = new URL(request.url);
        return (
          requestUrl.searchParams.get('repo') === repository &&
          videoUrls.includes(requestUrl.searchParams.get('url') ?? '')
        );
      }).length;
    },
    {
      cacheName: VIDEO_CACHE_NAME,
      repository: ITEM_REPOSITORY,
      videoUrls: [VIDEO_BODY_URL, VIDEO_COMMENT_URL],
    },
  );

const waitForVideoTiming = async (
  page: Page,
  selector: string,
): Promise<{ elementMs: number; frameMs: number }> =>
  page.evaluate((videoSelector) => {
    const state = window as Window & {
      videoClicks?: { clickAt: number; scope: string }[];
    };
    const clickAt = state.videoClicks?.at(-1)?.clickAt;
    if (clickAt === undefined) throw new Error('video click was not recorded');
    return new Promise<{ elementMs: number; frameMs: number }>((resolve) => {
      const observer = new MutationObserver(() => observeVideo());
      const observeVideo = (): void => {
        const video = document.querySelector<HTMLVideoElement>(videoSelector);
        if (video === null) return;
        const elementMs = performance.now() - clickAt;
        const complete = (): void => {
          observer.disconnect();
          resolve({ elementMs, frameMs: performance.now() - clickAt });
        };
        if (video.readyState >= 2) complete();
        else video.addEventListener('loadeddata', complete, { once: true });
      };
      observer.observe(document, { childList: true, subtree: true });
      observeVideo();
    });
  }, selector);

test('renders cached body and comment videos within response budgets after reload', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const harness = await startConsoleE2eHarness({
    itemBody: VIDEO_BODY_URL,
    commentBody: VIDEO_COMMENT_URL,
    mediaResponse: {
      body: fs.readFileSync(fixture),
      contentType: 'video/webm',
    },
    openedItemPriorityLoad: {
      itemCount: 0,
      backgroundTabItemCount: 0,
      commentDelayMs: 3000,
      bodyDelayMs: 3000,
      imagesPerItem: 0,
      imageDelayMs: 5,
    },
  });
  try {
    let attachmentKindRequests = 0;
    await page.addInitScript(() => {
      const state = window as Window & {
        videoClicks?: { clickAt: number; scope: string }[];
      };
      state.videoClicks = [];
      document.addEventListener(
        'click',
        (event) => {
          const target = event.target;
          if (!(target instanceof Element)) return;
          const scope =
            target.closest('.console-item-row') !== null
              ? 'comment'
              : target.closest('.console-panel-toggle') !== null
                ? 'detail'
                : null;
          if (scope !== null) {
            state.videoClicks?.push({ clickAt: event.timeStamp, scope });
          }
        },
        true,
      );
    });
    await page.route('**/api/attachment-kind**', async (route) => {
      attachmentKindRequests += 1;
      await page.waitForTimeout(3000);
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ kind: 'video' }),
      });
    });
    await page.goto(harness.appRootUrl);
    await expect(page.locator('.console-item-row').first()).toBeVisible();
    await expect
      .poll(() => readCachedVideoCount(page), { timeout: 90_000 })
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

    await page
      .locator('.console-item-row', {
        hasText:
          'Resolve the shared GitHub token rate-limit exhaustion blocker',
      })
      .click();
    const commentTiming = await waitForVideoTiming(
      page,
      '.console-comment video',
    );
    await page
      .locator('.console-panel-toggle', { hasText: 'Description' })
      .click();
    const detailTiming = await waitForVideoTiming(page, '.console-panel video');

    await page.evaluate(
      ({ commentTiming, detailTiming }) =>
        console.log({ commentTiming, detailTiming }),
      { commentTiming, detailTiming },
    );
    expect(commentTiming.elementMs).toBeLessThanOrEqual(200);
    expect(detailTiming.elementMs).toBeLessThanOrEqual(200);
    expect(commentTiming.frameMs).toBeLessThanOrEqual(2000);
    expect(detailTiming.frameMs).toBeLessThanOrEqual(2000);
    expect(
      harness.loadStats().consoleServerRequestsByPath['/api/media'] ?? 0,
    ).toBe(mediaRequestsBeforeReveal);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await harness.stop();
  }
});
