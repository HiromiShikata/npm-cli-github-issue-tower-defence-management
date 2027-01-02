import * as fs from 'node:fs';
import * as path from 'node:path';
import { devices, expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

test.use({ ...devices['Pixel 5'], hasTouch: true, isMobile: true });

const mediaSources = Array.from(
  { length: 8 },
  (_, index) =>
    `https://github.com/user-attachments/assets/production-video-target-${index}`,
);
const imageSources = [
  'https://github.com/user-attachments/assets/production-image-target',
];
const commentBody = `${mediaSources.join('\n\n')}\n\n![target](<${imageSources[0]}>)`;
const targetIssueUrl =
  'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/4001';
const fixture = path.join(
  __dirname,
  'fixtures',
  'production-size-cached-video.mp4',
);

type ProductionMediaMeasurement = {
  clickTime: number;
  commentMediaAttachedTime: number;
  requestTimings: Record<
    string,
    { requestStart: number; responseStart: number; responseEnd: number }
  >;
  frameTimes: Record<string, number>;
};

const installProductionMediaMeasurement = async (
  page: import('@playwright/test').Page,
): Promise<void> => {
  await page.evaluate(
    ({ mediaSources, imageSources }) => {
      const state = window as unknown as {
        productionMediaMeasurement?: {
          clickTime: number;
          commentMediaAttachedTime: number;
          requestTimings: Record<
            string,
            { requestStart: number; responseStart: number; responseEnd: number }
          >;
          frameTimes: Record<string, number>;
        };
      };
      const measurement: {
        clickTime: number;
        commentMediaAttachedTime: number;
        requestTimings: Record<
          string,
          { requestStart: number; responseStart: number; responseEnd: number }
        >;
        frameTimes: Record<string, number>;
      } = {
        clickTime: 0,
        commentMediaAttachedTime: 0,
        requestTimings: {},
        frameTimes: {},
      };
      state.productionMediaMeasurement = measurement;
      const recordRequest = (entry: PerformanceResourceTiming): void => {
        const url = new URL(entry.name);
        const source = url.searchParams.get('url');
        const isOpenedItemMedia =
          mediaSources.includes(source ?? '') ||
          imageSources.includes(source ?? '');
        if (
          ['/api/media', '/api/img'].includes(url.pathname) &&
          isOpenedItemMedia &&
          source !== null &&
          measurement.requestTimings[source] === undefined
        ) {
          measurement.requestTimings[source] = {
            requestStart: entry.startTime,
            responseStart: entry.responseStart,
            responseEnd: entry.responseEnd,
          };
        }
      };
      const recordMedia = (): void => {
        const comment = document.querySelector('.console-comment');
        const media = comment?.querySelectorAll('video, img');
        if (media !== undefined && media.length > 0) {
          if (measurement.commentMediaAttachedTime === 0) {
            measurement.commentMediaAttachedTime = performance.now();
          }
        }
        comment?.querySelectorAll('video').forEach((video, index) => {
          if (video.readyState >= 2) {
            if (measurement.frameTimes[String(index)] === undefined) {
              measurement.frameTimes[String(index)] =
                performance.now() - measurement.clickTime;
            }
          }
        });
      };
      performance.setResourceTimingBufferSize(10_000);
      new PerformanceObserver((list) => {
        list
          .getEntries()
          .map((entry) => entry as PerformanceResourceTiming)
          .forEach(recordRequest);
      }).observe({ type: 'resource', buffered: true });
      new MutationObserver(recordMedia).observe(document, {
        childList: true,
        subtree: true,
      });
      document.addEventListener('loadeddata', recordMedia, true);
      document.addEventListener(
        'click',
        (event) => {
          const target = event.target;
          if (
            target instanceof Element &&
            target.closest('.console-item-row') !== null
          ) {
            Object.assign(measurement, {
              clickTime: performance.now(),
              commentMediaAttachedTime: 0,
              frameTimes: {},
            });
          }
        },
        true,
      );
    },
    { mediaSources, imageSources },
  );
};

const installNavigationMediaMeasurement = async (
  page: import('@playwright/test').Page,
  mediaSource: string,
): Promise<void> => {
  await page.addInitScript((source) => {
    const state = window as unknown as {
      navigationMediaMeasurement?: {
        startedAt: number;
        firstFrameElapsedMs: number | null;
        requestStartMs: number | null;
      };
    };
    const measurement: {
      startedAt: number;
      firstFrameElapsedMs: number | null;
      requestStartMs: number | null;
    } = {
      startedAt: performance.now(),
      firstFrameElapsedMs: null,
      requestStartMs: null,
    };
    state.navigationMediaMeasurement = measurement;
    let frameCheckScheduled = false;
    const recordFrame = (): void => {
      const video = document.querySelector<HTMLVideoElement>(
        '.console-detail-body video',
      );
      const rect = video?.getBoundingClientRect();
      if (
        video !== null &&
        video.readyState >= 2 &&
        rect !== undefined &&
        rect.width > 0 &&
        rect.height > 0
      ) {
        measurement.firstFrameElapsedMs ??=
          performance.now() - measurement.startedAt;
        return;
      }
      if (measurement.firstFrameElapsedMs === null && !frameCheckScheduled) {
        frameCheckScheduled = true;
        requestAnimationFrame(() => {
          frameCheckScheduled = false;
          recordFrame();
        });
      }
    };
    document.addEventListener('loadeddata', recordFrame, true);
    new MutationObserver(recordFrame).observe(document, {
      childList: true,
      subtree: true,
    });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const resource = entry as PerformanceResourceTiming;
        const url = new URL(resource.name);
        if (
          url.pathname === '/api/media' &&
          url.searchParams.get('url') === source
        ) {
          measurement.requestStartMs ??=
            resource.startTime - measurement.startedAt;
        }
      }
    }).observe({ type: 'resource', buffered: true });
  }, mediaSource);
};

const readNavigationFirstFrameElapsedMs = async (
  page: import('@playwright/test').Page,
): Promise<number> => {
  const handle = await page.waitForFunction(
    () =>
      (
        window as unknown as {
          navigationMediaMeasurement?: {
            firstFrameElapsedMs: number | null;
          };
        }
      ).navigationMediaMeasurement?.firstFrameElapsedMs,
  );
  const elapsedMs = await handle.jsonValue();
  if (typeof elapsedMs !== 'number') {
    throw new Error('Production video first-frame timing was not recorded');
  }
  return elapsedMs;
};

const readStoredOpenedItemUrl = async (
  page: import('@playwright/test').Page,
  commentText: string,
): Promise<string | null> =>
  page.evaluate(async (commentText) => {
    const cache = await caches.open('console-api-v1');
    const entries = await cache.keys();
    const commentEntries = entries.filter(
      (entry) => new URL(entry.url).pathname === '/api/comments',
    );
    for (const commentEntry of commentEntries) {
      const commentResponse = await cache.match(commentEntry);
      if (commentResponse === undefined) continue;
      const commentPayload = (await commentResponse.json()) as {
        comments?: Array<{ body?: unknown }>;
      };
      if (
        !commentPayload.comments?.some(
          (comment) => comment.body === commentText,
        )
      ) {
        continue;
      }
      const itemUrl = new URL(commentEntry.url).searchParams.get('url');
      if (itemUrl === null) continue;
      const bodyEntry = entries.find((entry) => {
        const entryUrl = new URL(entry.url);
        return (
          entryUrl.pathname === '/api/itembody' &&
          entryUrl.searchParams.get('url') === itemUrl
        );
      });
      if (bodyEntry === undefined) continue;
      const bodyResponse = await cache.match(bodyEntry);
      if (bodyResponse === undefined) continue;
      const bodyPayload = (await bodyResponse.json()) as { body?: unknown };
      if (typeof bodyPayload.body === 'string' && bodyPayload.body !== '') {
        return itemUrl;
      }
    }
    return null;
  }, commentText);

test('shows a cached production-size detail video within 200 ms on direct navigation and reload', async ({
  page,
}) => {
  const mediaSource = mediaSources[0];
  const commentBody = mediaSource;
  const harness = await startConsoleE2eHarness({
    mediaResponse: {
      body: fs.readFileSync(fixture),
      contentType: 'video/mp4',
    },
    openedItemPriorityLoad: {
      itemCount: 24,
      backgroundTabItemCount: 0,
      imagesPerItem: 0,
      imageDelayMs: 0,
      bodyDelayMs: 0,
      commentDelayMs: 3_000,
    },
    getIssueOrPullRequestComments: async () => [
      {
        id: 1,
        author: 'Console E2E fixture',
        body: commentBody,
        createdAt: new Date('2026-06-17T06:12:40.000Z'),
      },
    ],
  });
  try {
    await page.route('**/api/attachment-kind**', (route) =>
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ kind: 'video' }),
      }),
    );
    await installNavigationMediaMeasurement(page, mediaSource);
    await page.goto(harness.appRootUrl);
    const row = page.locator('.console-item-row').first();
    await expect(row).toBeVisible();
    await row.click();
    await expect(page.locator('.console-detail-body video')).toHaveCount(1);
    await expect
      .poll(() =>
        page.evaluate(async (source) => {
          const cache = await caches.open('console-image-v1');
          return (await cache.keys()).some(
            (entry) => new URL(entry.url).searchParams.get('url') === source,
          );
        }, mediaSource),
      )
      .toBe(true);

    await expect
      .poll(() => readStoredOpenedItemUrl(page, commentBody))
      .toMatch(/^https:\/\/github\.com\//);
    const storedOpenedItemUrl = await readStoredOpenedItemUrl(
      page,
      commentBody,
    );
    if (storedOpenedItemUrl === null) {
      throw new Error('The opened item detail was not stored');
    }
    expect(storedOpenedItemUrl).toMatch(/^https:\/\/github\.com\//);
    console.log(`production-opened-item-url: ${storedOpenedItemUrl}`);

    harness.setOpenedItemBodyDelayMs(3_000);
    console.log(`PROBE-PHASE1\n${await dumpTimingProbe(page)}`);
    harness.setMediaResponseDelayMs(2_000);
    const directDetailUrl = page.url();
    expect(new URL(directDetailUrl).hash).toMatch(/^#item\/.+/);
    console.log(`production-opened-detail-url: ${directDetailUrl}`);
    await page.goto('about:blank');
    await page.goto(directDetailUrl, { waitUntil: 'commit' });
    await expect(page.locator('.console-detail-body video')).toHaveCount(1);
    const directElapsedMs = await readNavigationFirstFrameElapsedMs(page);
    console.log(`production-cached-video-direct-ms: ${directElapsedMs}`);
    expect(directElapsedMs).toBeLessThanOrEqual(200);

    await page.reload({ waitUntil: 'commit' });
    await expect(page.locator('.console-detail-body video')).toHaveCount(1);
    const reloadElapsedMs = await readNavigationFirstFrameElapsedMs(page);
    console.log(`production-cached-video-reload-ms: ${reloadElapsedMs}`);
    expect(reloadElapsedMs).toBeLessThanOrEqual(200);
  } finally {
    await harness.stop();
  }
});

test('shows every cached production-size list video within 200 ms', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    mediaResponse: {
      body: fs.readFileSync(fixture),
      contentType: 'video/mp4',
    },
    openedItemPriorityLoad: {
      itemCount: 400,
      backgroundTabItemCount: 400,
      imagesPerItem: 4,
      imageDelayMs: 20,
      bodyDelayMs: 0,
      commentDelayMs: 0,
    },
    getIssueOrPullRequestComments: async (url) =>
      url === targetIssueUrl
        ? [
            {
              id: 1,
              author: 'Console E2E fixture',
              body: commentBody,
              createdAt: new Date('2026-06-17T06:12:40.000Z'),
            },
          ]
        : [
            {
              id: 1,
              author: 'Console E2E fixture',
              body: 'Console E2E background comment.',
              createdAt: new Date('2026-06-17T06:12:40.000Z'),
            },
          ],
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
      name: 'issueOpen Priority issue 2 #',
    });
    await expect(row).toBeVisible();
    await installTimingProbe(page);
    await row.click();
    await expect
      .poll(() => page.locator('.console-detail-body video').count())
      .toBe(8);
    await expect
      .poll(() =>
        page.evaluate(async (sources) => {
          const cache = await caches.open('console-image-v1');
          const entries = await cache.keys();
          return sources.every((source) =>
            entries.some(
              (entry) => new URL(entry.url).searchParams.get('url') === source,
            ),
          );
        }, imageSources),
      )
      .toBe(true);
    for (const source of mediaSources) {
      await expect
        .poll(() =>
          page.evaluate(async (expectedSource) => {
            const cache = await caches.open('console-image-v1');
            return (await cache.keys()).some(
              (entry) =>
                new URL(entry.url).searchParams.get('url') === expectedSource,
            );
          }, source),
        )
        .toBe(true);
    }
    console.log(`PROBE-P1\n${await dumpTimingProbe(page)}`);
    harness.setMediaResponseDelayMs(2_000);
    await page.goto(harness.appRootUrl);
    await page.getByText('Awaiting Owner', { exact: true }).click();
    await expect(row).toBeVisible();
    const rowHandle = await row.elementHandle();
    if (rowHandle === null) {
      throw new Error('The production-size list row was not found');
    }
    await rowHandle.scrollIntoViewIfNeeded();
    await installProductionMediaMeasurement(page);
    const client = await page.context().newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await rowHandle.click();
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
    const measured = await page.evaluate(
      ({ mediaSources, imageSources }) => {
        const measurement = (
          window as unknown as {
            productionMediaMeasurement: ProductionMediaMeasurement;
          }
        ).productionMediaMeasurement;
        performance
          .getEntriesByType('resource')
          .map((entry) => entry as PerformanceResourceTiming)
          .forEach((entry) => {
            const url = new URL(entry.name);
            const source = url.searchParams.get('url');
            const isOpenedItemMedia =
              mediaSources.includes(source ?? '') ||
              imageSources.includes(source ?? '');
            if (
              ['/api/media', '/api/img'].includes(url.pathname) &&
              isOpenedItemMedia &&
              source !== null &&
              measurement.requestTimings[source] === undefined
            ) {
              measurement.requestTimings[source] = {
                requestStart: entry.startTime,
                responseStart: entry.responseStart,
                responseEnd: entry.responseEnd,
              };
            }
          });
        return measurement;
      },
      { mediaSources, imageSources },
    );
    Object.assign(measurement, measured);
    const frameElapsedMs = Object.values(measurement.frameTimes).map(
      (frameTime) => frameTime,
    );
    const requestTimings = Object.values(measurement.requestTimings);
    const requestElapsedMs = requestTimings.map(
      (timing) => timing.requestStart - measurement.clickTime,
    );
    const responseElapsedMs = requestTimings.map((timing) => ({
      responseStart: timing.responseStart - measurement.clickTime,
      responseEnd: timing.responseEnd - measurement.clickTime,
    }));
    const requestStartBySource = Object.fromEntries(
      Object.entries(measurement.requestTimings).map(([source, timing]) => [
        source,
        timing.requestStart - measurement.clickTime,
      ]),
    );
    const commentRenderElapsedMs =
      measurement.commentMediaAttachedTime - measurement.clickTime;
    Object.entries(requestStartBySource).forEach(([source, requestStart]) => {
      console.log(JSON.stringify({ source, requestStart }));
    });
    console.log(
      JSON.stringify({
        frameElapsedMs,
        requestStartBySource,
        requestElapsedMs,
        responseElapsedMs,
        commentRenderElapsedMs,
      }),
    );
    expect(Math.max(...frameElapsedMs)).toBeLessThanOrEqual(200);
    expect(Object.keys(measurement.requestTimings)).toHaveLength(9);
    expect(Math.max(...requestElapsedMs)).toBeLessThanOrEqual(
      commentRenderElapsedMs,
    );
  } finally {
    await harness.stop();
  }
});

test('shows a stored comment image within 200 ms on direct navigation and reload', async ({
  page,
}) => {
  const imageSource =
    'https://github.com/user-attachments/assets/production-comment-image-target';
  const commentBody = `![target](<${imageSource}>)`;
  const imageFixture = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const harness = await startConsoleE2eHarness({
    mediaResponse: { body: imageFixture, contentType: 'image/png' },
    openedItemPriorityLoad: {
      itemCount: 24,
      backgroundTabItemCount: 0,
      imagesPerItem: 0,
      imageDelayMs: 0,
      bodyDelayMs: 0,
      commentDelayMs: 3_000,
    },
    getIssueOrPullRequestComments: async () => [
      {
        id: 1,
        author: 'Console E2E fixture',
        body: commentBody,
        createdAt: new Date('2026-06-17T06:12:40.000Z'),
      },
    ],
  });
  try {
    await page.route('**/api/attachment-kind**', (route) =>
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ kind: 'image' }),
      }),
    );
    await page.addInitScript(() => {
      const state = window as unknown as {
        storedImageMeasurement?: {
          startedAt: number;
          displayedAt: number | null;
        };
      };
      state.storedImageMeasurement = {
        startedAt: performance.now(),
        displayedAt: null,
      };
      let displayCheckScheduled = false;
      const record = (): void => {
        const image = document.querySelector<HTMLImageElement>(
          '.console-detail-body img',
        );
        const measurement = state.storedImageMeasurement;
        const rect = image?.getBoundingClientRect();
        if (
          image?.complete &&
          image.naturalWidth > 0 &&
          measurement !== undefined &&
          rect !== undefined &&
          rect.width > 0 &&
          rect.height > 0
        ) {
          measurement.displayedAt ??= performance.now();
          return;
        }
        if (measurement?.displayedAt === null && !displayCheckScheduled) {
          displayCheckScheduled = true;
          requestAnimationFrame(() => {
            displayCheckScheduled = false;
            record();
          });
        }
      };
      new MutationObserver(record).observe(document, {
        childList: true,
        subtree: true,
      });
      document.addEventListener('load', record, true);
    });
    await page.goto(harness.appRootUrl);
    const row = page.locator('.console-item-row').first();
    await expect(row).toBeVisible();
    await row.click();
    await expect(page.locator('.console-detail-body img')).toHaveCount(1);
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
    harness.setOpenedItemBodyDelayMs(3_000);
    harness.setMediaResponseDelayMs(2_000);
    const directDetailUrl = page.url();
    await page.goto('about:blank');
    await page.goto(directDetailUrl, { waitUntil: 'commit' });
    await expect(page.locator('.console-detail-body img')).toHaveCount(1);
    await page.waitForFunction(
      () =>
        (
          window as unknown as {
            storedImageMeasurement: { displayedAt: number | null };
          }
        ).storedImageMeasurement.displayedAt !== null,
    );
    const directElapsedMs = await page.evaluate(() => {
      const measurement = (
        window as unknown as {
          storedImageMeasurement: {
            startedAt: number;
            displayedAt: number | null;
          };
        }
      ).storedImageMeasurement;
      if (measurement.displayedAt === null) {
        throw new Error('stored image display time was not recorded');
      }
      return measurement.displayedAt - measurement.startedAt;
    });
    console.log(`stored-comment-image-direct-ms: ${directElapsedMs}`);
    expect(directElapsedMs).toBeLessThanOrEqual(200);
    await page.reload({ waitUntil: 'commit' });
    await expect(page.locator('.console-detail-body img')).toHaveCount(1);
    await page.waitForFunction(
      () =>
        (
          window as unknown as {
            storedImageMeasurement: { displayedAt: number | null };
          }
        ).storedImageMeasurement.displayedAt !== null,
    );
    const reloadElapsedMs = await page.evaluate(() => {
      const measurement = (
        window as unknown as {
          storedImageMeasurement: {
            startedAt: number;
            displayedAt: number | null;
          };
        }
      ).storedImageMeasurement;
      if (measurement.displayedAt === null) {
        throw new Error('stored image display time was not recorded');
      }
      return measurement.displayedAt - measurement.startedAt;
    });
    console.log(`stored-comment-image-reload-ms: ${reloadElapsedMs}`);
    expect(reloadElapsedMs).toBeLessThanOrEqual(200);
  } finally {
    await harness.stop();
  }
});

const installTimingProbe = async (
  page: import('@playwright/test').Page,
): Promise<void> => {
  await page.evaluate(() => {
    const probeState = window as unknown as { __probe?: { events: string[] } };
    probeState.__probe = { events: [] };
    const push = (message: string): void => {
      probeState.__probe?.events.push(`${Date.now()} ${message}`);
    };
    document.addEventListener(
      'click',
      (event) => {
        const target = event.target;
        if (
          target instanceof Element &&
          target.closest('.console-item-row') !== null
        ) {
          push('click');
        }
      },
      true,
    );
    document.addEventListener(
      'loadeddata',
      (event) => {
        const media = event.target;
        if (media instanceof HTMLVideoElement) {
          const index = Array.from(document.querySelectorAll('video')).indexOf(
            media,
          );
          push(`loadeddata video=${index}`);
        }
      },
      true,
    );
    document.addEventListener(
      'error',
      (event) => {
        const media = event.target;
        if (media instanceof HTMLVideoElement) {
          push(
            `error video=${Array.from(document.querySelectorAll('video')).indexOf(media)}`,
          );
        }
      },
      true,
    );
  });
};

const dumpTimingProbe = async (
  page: import('@playwright/test').Page,
): Promise<string> =>
  page.evaluate(() => {
    const probeState = window as unknown as { __probe?: { events: string[] } };
    const requests = performance
      .getEntriesByType('resource')
      .map((entry) => entry as PerformanceResourceTiming)
      .filter((entry) => new URL(entry.name).pathname === '/api/media')
      .map((entry) => {
        const source = new URL(entry.name).searchParams.get('url') ?? '';
        return `${Math.round(performance.timeOrigin + entry.startTime)} media-end ${Math.round(performance.timeOrigin + entry.responseEnd)} ${source.slice(-20)}`;
      });
    return [...(probeState.__probe?.events ?? []), ...requests].join('\n');
  });

test.afterEach(async ({ page }, testInfo) => {
  if (!testInfo.title.includes('list video')) return;
  const dump = await dumpTimingProbe(page).catch((error: unknown) =>
    String(error),
  );
  console.log(`PROBE-DUMP status=${testInfo.status}\n${dump}`);
});
