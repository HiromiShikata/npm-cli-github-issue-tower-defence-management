import * as fs from 'node:fs';
import * as path from 'node:path';
import { devices, expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

test.use({ ...devices['Pixel 5'], hasTouch: true, isMobile: true });

const sources = Array.from(
  { length: 8 },
  (_, index) =>
    `https://github.com/user-attachments/assets/list-video-${index}`,
);
const commentBody = sources.join('\n\n');
const fixture = path.join(__dirname, 'fixtures', 'csp-sample.webm');

type StoredVideoMeasurement = {
  clickTime: number;
  frameTimes: Record<string, number>;
  imagesLoaded: boolean;
};

const installStoredVideoMeasurement = async (
  page: import('@playwright/test').Page,
): Promise<void> => {
  await page.evaluate(() => {
    const state = window as unknown as {
      storedVideoMeasurement?: {
        clickTime: number | null;
        frameTimes: Record<string, number>;
        imagesLoaded: boolean;
      };
    };
    state.storedVideoMeasurement = {
      clickTime: null,
      frameTimes: {},
      imagesLoaded: false,
    };
    let detail: Element | null = null;
    let detailObserver: MutationObserver | null = null;
    const recordVideo = (video: HTMLVideoElement): void => {
      const measurement = state.storedVideoMeasurement;
      const index =
        detail === null
          ? -1
          : Array.from(detail.querySelectorAll('video')).indexOf(video);
      measurement !== undefined &&
        measurement.clickTime !== null &&
        index >= 0 &&
        video.readyState >= 2 &&
        (measurement.frameTimes[String(index)] ??= performance.now());
    };
    const updateImages = (): void => {
      const measurement = state.storedVideoMeasurement;
      measurement !== undefined &&
        detail !== null &&
        (measurement.imagesLoaded = Array.from(
          detail.querySelectorAll('img'),
        ).every(
          (image) =>
            (image as HTMLImageElement).complete &&
            (image as HTMLImageElement).naturalWidth > 0,
        ));
    };
    const observeElement = (element: Element): void => {
      element.matches('video') &&
        element.addEventListener('loadeddata', () =>
          recordVideo(element as HTMLVideoElement),
        );
      element.matches('img') && element.addEventListener('load', updateImages);
      element.querySelectorAll('video').forEach((video) => {
        video.addEventListener('loadeddata', () => recordVideo(video));
        recordVideo(video);
      });
      element
        .querySelectorAll('img')
        .forEach((image) => image.addEventListener('load', updateImages));
      updateImages();
    };
    const connectDetail = (): void => {
      detail ??= document.querySelector('.console-detail-body');
      detailObserver === null &&
        detail !== null &&
        ((detailObserver = new MutationObserver((mutations) => {
          mutations.forEach((mutation) =>
            mutation.addedNodes.forEach(
              (node) =>
                node.nodeType === Node.ELEMENT_NODE &&
                observeElement(node as Element),
            ),
          );
          updateImages();
        })).observe(detail, { childList: true, subtree: true }),
        observeElement(detail));
    };
    new MutationObserver(connectDetail).observe(document, {
      childList: true,
      subtree: true,
    });
    document.addEventListener(
      'click',
      (event) => {
        const target = event.target;
        target instanceof Element &&
          target.closest('.console-item-row') !== null &&
          state.storedVideoMeasurement !== undefined &&
          ((state.storedVideoMeasurement.clickTime = performance.now()),
          (state.storedVideoMeasurement.frameTimes = {}),
          connectDetail(),
          detail && observeElement(detail));
      },
      true,
    );
    connectDetail();
  });
};

test('opens every stored list video within 200 ms before background work resumes', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    itemBody: '',
    commentBody,
    mediaResponse: {
      body: fs.readFileSync(fixture),
      contentType: 'video/webm',
    },
    openedItemPriorityLoad: {
      itemCount: 80,
      backgroundTabItemCount: 80,
      imagesPerItem: 4,
      imageDelayMs: 20,
      bodyDelayMs: 500,
      commentDelayMs: 500,
    },
  });
  const failedOnScreenMedia: string[] = [];
  const openedItemUrls = new Set<string>();
  let openedItemUrl = '';
  const interferingRequests: string[] = [];
  let measurementStarted = false;
  let detailMediaLoaded = false;
  page.on('requestfailed', (request) => {
    const url = new URL(request.url());
    request.resourceType() === 'media' &&
      url.searchParams.get('itemUrl') === openedItemUrl &&
      failedOnScreenMedia.push(request.url());
  });
  page.on('request', (request) => {
    const url = new URL(request.url());
    request.resourceType() === 'media' &&
      sources.includes(url.searchParams.get('url') ?? '') &&
      url.searchParams.get('itemUrl') !== null &&
      openedItemUrls.add(url.searchParams.get('itemUrl') ?? '');
    const requestItemUrl = url.searchParams.get(
      url.pathname === '/api/media' ? 'itemUrl' : 'url',
    );
    const isBackground =
      ['/api/img', '/api/itembody', '/api/comments', '/api/media'].includes(
        url.pathname,
      ) && requestItemUrl !== openedItemUrl;
    isBackground &&
      measurementStarted &&
      !detailMediaLoaded &&
      interferingRequests.push(request.url());
  });
  try {
    await page.route('**/api/attachment-kind**', (route) =>
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ kind: 'video' }),
      }),
    );
    await page.goto(harness.appRootUrl);
    await page.getByText('Awaiting Owner', { exact: true }).click();
    const row = page.getByRole('button', {
      name: 'issueOpen Priority issue 1 #',
    });
    await expect(row).toBeVisible();
    await row.click();
    await expect
      .poll(() => page.locator('.console-detail-body video').count(), {
        timeout: 10_000,
      })
      .toBe(8);
    await expect
      .poll(
        () =>
          page.evaluate(async (urls) => {
            const cache = await caches.open('console-image-v1');
            return (await cache.keys()).filter((entry) =>
              urls.includes(new URL(entry.url).searchParams.get('url') ?? ''),
            ).length;
          }, sources),
        { timeout: 90_000 },
      )
      .toBe(8);
    openedItemUrl = Array.from(openedItemUrls)[0] ?? '';
    expect(openedItemUrl).not.toBe('');
    await page.goto(harness.appRootUrl);
    await page.getByText('Awaiting Owner', { exact: true }).click();
    await expect(row).toBeVisible();
    await installStoredVideoMeasurement(page);
    measurementStarted = true;
    await row.click();
    await expect
      .poll(() => page.locator('.console-detail-body video').count(), {
        timeout: 10_000,
      })
      .toBe(8);
    const measurement = await page
      .waitForFunction(
        () => {
          const value = (
            window as unknown as {
              storedVideoMeasurement?: StoredVideoMeasurement;
            }
          ).storedVideoMeasurement;
          return value !== undefined &&
            Object.keys(value.frameTimes).length === 8 &&
            value.imagesLoaded
            ? value
            : null;
        },
        undefined,
        { timeout: 10_000 },
      )
      .then((handle) => handle.jsonValue() as Promise<StoredVideoMeasurement>);
    const elapsed =
      Math.max(...Object.values(measurement.frameTimes)) -
      measurement.clickTime;
    console.log(`stored-list-video-first-frame-ms: ${elapsed}`);
    expect(Object.keys(measurement.frameTimes)).toHaveLength(8);
    expect(elapsed).toBeLessThanOrEqual(200);
    detailMediaLoaded = true;
    expect(failedOnScreenMedia).toEqual([]);
    expect(interferingRequests).toEqual([]);
  } finally {
    await harness.stop();
  }
});
