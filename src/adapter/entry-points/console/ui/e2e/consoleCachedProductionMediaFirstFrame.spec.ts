import * as fs from 'node:fs';
import * as path from 'node:path';
import { devices, expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

test.use({ ...devices['Pixel 5'], hasTouch: true, isMobile: true });

const mediaSources = Array.from(
  { length: 8 },
  (_, index) =>
    `https://github.com/user-attachments/assets/production-video-${index}`,
);
const imageSource =
  'https://github.com/user-attachments/assets/production-image-0';
const commentBody = mediaSources.join('\n\n');
const itemBody = `![production image](${imageSource})`;
const fixture = path.join(
  __dirname,
  'fixtures',
  'production-size-cached-video.mp4',
);

type ProductionMediaMeasurement = {
  clickTime: number;
  commentMediaAttachedTime: number;
  requestStartTimes: Record<string, number>;
  frameTimes: Record<string, number>;
};

const installProductionMediaMeasurement = async (
  page: import('@playwright/test').Page,
): Promise<void> => {
  await page.evaluate(() => {
    const state = window as unknown as {
      productionMediaMeasurement?: {
        clickTime: number;
        commentMediaAttachedTime: number;
        requestStartTimes: Record<string, number>;
        frameTimes: Record<string, number>;
      };
    };
    const measurement: {
      clickTime: number;
      commentMediaAttachedTime: number;
      requestStartTimes: Record<string, number>;
      frameTimes: Record<string, number>;
    } = {
      clickTime: 0,
      commentMediaAttachedTime: 0,
      requestStartTimes: {},
      frameTimes: {},
    };
    state.productionMediaMeasurement = measurement;
    const recordRequests = (): void => {
      performance
        .getEntriesByType('resource')
        .map((entry) => entry as PerformanceResourceTiming)
        .filter((entry) => {
          const url = new URL(entry.name);
          return (
            entry.startTime >= measurement.clickTime &&
            (url.pathname === '/api/media' || url.pathname === '/api/img')
          );
        })
        .forEach((entry) => {
          measurement.requestStartTimes[entry.name] ??= entry.startTime;
        });
    };
    const recordMedia = (): void => {
      const detail = document.querySelector('.console-detail-body');
      const media = detail?.querySelectorAll(
        '.console-comment video, .console-detail-body img',
      );
      media?.length &&
        (measurement.commentMediaAttachedTime ||= performance.now());
      detail?.querySelectorAll('video').forEach((video, index) => {
        video.readyState >= 2 &&
          (measurement.frameTimes[String(index)] ??=
            performance.now() - measurement.clickTime);
      });
      recordRequests();
    };
    new MutationObserver(recordMedia).observe(document, {
      childList: true,
      subtree: true,
    });
    document.addEventListener('loadeddata', recordMedia, true);
    document.addEventListener(
      'click',
      (event) => {
        const target = event.target;
        target instanceof Element &&
          target.closest('.console-item-row') !== null &&
          Object.assign(measurement, {
            clickTime: performance.now(),
            commentMediaAttachedTime: 0,
            requestStartTimes: {},
            frameTimes: {},
          });
      },
      true,
    );
  });
};

test('shows every cached production-size list video within 200 ms', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    itemBody,
    commentBody,
    mediaResponseDelayMs: 2_000,
    mediaResponse: {
      body: fs.readFileSync(fixture),
      contentType: 'video/mp4',
    },
    openedItemPriorityLoad: {
      itemCount: 1,
      backgroundTabItemCount: 1,
      imagesPerItem: 0,
      imageDelayMs: 20,
      bodyDelayMs: 0,
      commentDelayMs: 0,
    },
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
      .poll(() => page.locator('.console-detail-body video').count())
      .toBe(8);
    await expect
      .poll(
        () =>
          page.evaluate(async (urls) => {
            const cache = await caches.open('console-image-v1');
            return (await cache.keys()).filter((entry) =>
              urls.includes(new URL(entry.url).searchParams.get('url') ?? ''),
            ).length;
          }, mediaSources),
        { timeout: 90_000 },
      )
      .toBe(8);
    await expect
      .poll(() =>
        page.evaluate(async (source) => {
          const cache = await caches.open('console-image-v1');
          return (await cache.keys()).some(
            (entry) => new URL(entry.url).searchParams.get('url') === source,
          );
        }, imageSource),
      )
      .toBe(true);
    await page.goto(harness.appRootUrl);
    await page.getByText('Awaiting Owner', { exact: true }).click();
    await expect(row).toBeVisible();
    await installProductionMediaMeasurement(page);
    page.on('request', (request) => {
      const requestUrl = new URL(request.url());
      ['/api/media', '/api/img'].includes(requestUrl.pathname) &&
        void page
          .evaluate((url) => {
            const measurement = (
              window as unknown as {
                productionMediaMeasurement?: ProductionMediaMeasurement;
              }
            ).productionMediaMeasurement;
            const requestStartTime = performance.now();
            measurement !== undefined &&
              measurement.clickTime > 0 &&
              requestStartTime >= measurement.clickTime &&
              (measurement.requestStartTimes[url] ??= requestStartTime);
          }, request.url())
          .catch(() => undefined);
    });
    await row.click();
    await expect
      .poll(() => page.locator('.console-detail-body video').count())
      .toBe(8);
    const measurement = await page
      .waitForFunction(() => {
        const value = (
          window as unknown as {
            productionMediaMeasurement?: ProductionMediaMeasurement;
          }
        ).productionMediaMeasurement;
        return value !== undefined &&
          value.commentMediaAttachedTime > 0 &&
          Object.keys(value.frameTimes).length === 8
          ? value
          : null;
      })
      .then(
        (handle) => handle.jsonValue() as Promise<ProductionMediaMeasurement>,
      );
    const frameElapsedMs = Object.values(measurement.frameTimes).map(
      (frameTime) => frameTime,
    );
    const requestElapsedMs = Object.values(measurement.requestStartTimes).map(
      (startTime) => startTime - measurement.clickTime,
    );
    const commentRenderElapsedMs =
      measurement.commentMediaAttachedTime - measurement.clickTime;
    console.log(
      JSON.stringify({
        frameElapsedMs,
        requestElapsedMs,
        commentRenderElapsedMs,
      }),
    );
    expect(Math.max(...frameElapsedMs)).toBeLessThanOrEqual(200);
    expect(requestElapsedMs).not.toHaveLength(0);
    expect(Math.max(...requestElapsedMs)).toBeLessThanOrEqual(
      commentRenderElapsedMs,
    );
  } finally {
    await harness.stop();
  }
});
