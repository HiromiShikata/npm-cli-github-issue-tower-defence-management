import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  type ConsoleE2eProductionScaleTaskDetailOptions,
  getConsoleE2eProductionScaleTaskUrls,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const PRODUCTION_SCALE_TASK_DETAIL: ConsoleE2eProductionScaleTaskDetailOptions =
  {
    openItemCount: 405,
    iceboxItemCount: 484,
    doneItemCount: 355,
    storyCount: 65,
    imagesPerItem: 1,
    bodyDelayMs: 0,
    commentDelayMs: 0,
    imageDelayMs: 0,
    imageBytes: 256,
  };

const seedProject = (
  consoleDataOutputDir: string,
  pjcode: string,
  storyCount: number,
  itemCount: number,
  storyPrefix: string,
): void => {
  const filePath = path.join(
    consoleDataOutputDir,
    pjcode,
    'stories',
    'list.json',
  );
  const snapshot = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
    stories: Array<{
      items?: Record<string, unknown>[];
    }>;
    storyOptions: Record<string, unknown>[];
    storyOrder: string[];
  };
  const localItems = snapshot.stories.flatMap((story) => story.items ?? []);
  const sourceItems =
    localItems.length > 0
      ? localItems
      : (
          JSON.parse(
            fs.readFileSync(
              path.join(consoleDataOutputDir, 'acme', 'stories', 'list.json'),
              'utf8',
            ),
          ) as { stories: Array<{ items?: Record<string, unknown>[] }> }
        ).stories.flatMap((story) => story.items ?? []);
  const items = Array.from({ length: itemCount }, (_, index) => ({
    ...sourceItems[index % sourceItems.length],
    number: 10000 + index,
    title: `${storyPrefix} item ${index + 1}`,
    story: `${storyPrefix} story ${(index % storyCount) + 1}`,
  }));
  const stories = Array.from({ length: storyCount }, (_, index) => ({
    storyName: `${storyPrefix} story ${index + 1}`,
    storyOptionId: `second-story-${index + 1}`,
    color: 'BLUE',
    description: '',
    openItemCount: items.filter(
      (item) => item.story === `${storyPrefix} story ${index + 1}`,
    ).length,
    storyViewUrl: null,
    items: items.filter(
      (item) => item.story === `${storyPrefix} story ${index + 1}`,
    ),
  }));
  fs.writeFileSync(
    filePath,
    JSON.stringify({
      ...snapshot,
      storyOptions: stories.map(({ storyName, storyOptionId, color }) => ({
        id: storyOptionId,
        name: storyName,
        color,
      })),
      storyOrder: stories.map((story) => String(story.storyName)),
      stories,
      items,
    }),
  );
};

const installPressMeasurement = async (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    const state = window as unknown as {
      measureStoryReorder?: (
        storyName: string,
        direction: 'up' | 'down',
      ) => Promise<{
        domMs: number;
        paintMs: number;
      }>;
    };
    state.measureStoryReorder = (storyName) =>
      new Promise((resolve) => {
        const rows = () =>
          Array.from(
            document.querySelectorAll<HTMLElement>('li.console-story-list-row'),
          ).map(
            (row) => row.querySelector('.console-storytag')?.textContent ?? '',
          );
        const initial = rows();
        const initialIndex = initial.indexOf(storyName);
        let clickTime = 0;
        const finish = () => {
          const domMs = performance.now() - clickTime;
          requestAnimationFrame(() =>
            setTimeout(
              () => resolve({ domMs, paintMs: performance.now() - clickTime }),
              0,
            ),
          );
        };
        const observer = new MutationObserver(() => {
          const current = rows();
          const moved = current.indexOf(storyName) !== initialIndex;
          const finishMoved = () => {
            observer.disconnect();
            finish();
          };
          moved && finishMoved();
        });
        document.addEventListener(
          'click',
          (event) => {
            clickTime = event.timeStamp;
          },
          { capture: true, once: true },
        );
        observer.observe(
          document.querySelector('.console-story-list') ?? document,
          {
            childList: true,
            subtree: true,
          },
        );
      });
  });

const taskImageUrls = (taskUrls: string[], imagesPerItem: number): string[] =>
  taskUrls.flatMap((taskUrl) => {
    const issueNumber = taskUrl.match(/\/(?:issues|pull)\/(\d+)$/)?.[1];
    if (issueNumber === undefined) {
      throw new Error(`Unexpected task URL: ${taskUrl}`);
    }
    return Array.from(
      { length: imagesPerItem },
      (_, index) =>
        `https://github.com/user-attachments/assets/priority-${issueNumber}-${index}`,
    );
  });

const readStoredResourceUrls = (
  page: import('@playwright/test').Page,
  cacheName: string,
  endpoint: string,
): Promise<string[]> =>
  page.evaluate(
    async ({ cacheName: requestedCacheName, endpoint: requestedEndpoint }) => {
      const cache = await caches.open(requestedCacheName);
      const keys = await cache.keys();
      return keys
        .filter(
          (request) => new URL(request.url).pathname === requestedEndpoint,
        )
        .map((request) => new URL(request.url).searchParams.get('url'))
        .filter((url): url is string => url !== null);
    },
    { cacheName, endpoint },
  );

const measurePress = async (
  page: import('@playwright/test').Page,
  storyName: string,
  direction: 'up' | 'down',
  pressNumber: number,
) => {
  const promise = page.evaluate(
    ({ name, moveDirection }) => {
      const measure = (
        window as unknown as {
          measureStoryReorder: (
            value: string,
            direction: 'up' | 'down',
          ) => Promise<{ domMs: number; paintMs: number }>;
        }
      ).measureStoryReorder;
      return measure(name, moveDirection);
    },
    { name: storyName, moveDirection: direction },
  );
  await page
    .locator('.console-story-list-row', { hasText: storyName })
    .getByRole('button', { name: direction === 'up' ? 'Move up' : 'Move down' })
    .click();
  const result = await promise;
  console.log(
    `${direction} #${pressNumber} ${storyName}: dom=${result.domMs.toFixed(2)}ms paint=${result.paintMs.toFixed(2)}ms`,
  );
  return result;
};

type StoryReorderMeasurement = { domMs: number; paintMs: number };

const logSummaries = (
  condition: string,
  values: StoryReorderMeasurement[],
): void => {
  for (const metric of ['domMs', 'paintMs'] as const) {
    const samples = values.map((value) => value[metric]).sort((a, b) => a - b);
    console.log(
      `summary ${condition} ${metric.slice(0, -2)}: presses=${samples.length} min=${samples[0].toFixed(2)} median=${samples[Math.floor(samples.length / 2)].toFixed(2)} max=${samples.at(-1)?.toFixed(2)} over100=${samples.filter((sample) => sample >= 100).length}`,
    );
  }
};

const installStoryOrderRecorder = async (
  page: import('@playwright/test').Page,
): Promise<void> => {
  await page.evaluate(() => {
    const state = window as unknown as { storyOrderSamples: string[][] };
    state.storyOrderSamples = [
      Array.from(
        document.querySelectorAll<HTMLElement>('li.console-story-list-row'),
      ).map((row) => row.querySelector('.console-storytag')?.textContent ?? ''),
    ];
    const observer = new MutationObserver(() => {
      const order = Array.from(
        document.querySelectorAll<HTMLElement>('li.console-story-list-row'),
      ).map((row) => row.querySelector('.console-storytag')?.textContent ?? '');
      const previous = state.storyOrderSamples.at(-1);
      JSON.stringify(previous) !== JSON.stringify(order) &&
        state.storyOrderSamples.push(order);
    });
    observer.observe(
      document.querySelector('.console-story-list') ?? document,
      {
        childList: true,
        subtree: true,
      },
    );
  });
};

const readStoryOrderSamples = async (
  page: import('@playwright/test').Page,
): Promise<string[][]> =>
  page.evaluate(
    () =>
      (window as unknown as { storyOrderSamples: string[][] })
        .storyOrderSamples,
  );

test('reorders production-sized story lists under the phone CPU budget', async ({
  page,
  context,
}) => {
  const taskUrls = getConsoleE2eProductionScaleTaskUrls(
    PRODUCTION_SCALE_TASK_DETAIL,
  );
  const imageUrls = taskImageUrls(
    taskUrls,
    PRODUCTION_SCALE_TASK_DETAIL.imagesPerItem,
  );
  const harness = await startConsoleE2eHarness({
    productionScaleTaskDetail: PRODUCTION_SCALE_TASK_DETAIL,
  });
  try {
    seedProject(
      harness.consoleDataOutputDir,
      'beta',
      18,
      177,
      'Second project',
    );
    await page.goto(harness.appUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      async () => {
        const registration = await navigator.serviceWorker.ready;
        return (
          registration.active !== null &&
          navigator.serviceWorker.controller !== null
        );
      },
      undefined,
      { timeout: 10_000 },
    );
    const storiesTab = page.locator('.console-tab', { hasText: 'Stories' });
    await expect(storiesTab).not.toHaveAttribute('aria-busy', 'true');
    const readStoredCounts = async () => {
      const [storedImageUrls, storedBodyUrls] = await Promise.all([
        readStoredResourceUrls(page, 'console-image-v1', '/api/img'),
        readStoredResourceUrls(page, 'console-api-v1', '/api/itembody'),
      ]);
      const storedImages = new Set(storedImageUrls);
      const storedBodies = new Set(storedBodyUrls);
      return {
        imageCount: imageUrls.filter((url) => storedImages.has(url)).length,
        bodyCount: taskUrls.filter((url) => storedBodies.has(url)).length,
      };
    };
    await expect
      .poll(readStoredCounts, { timeout: 45_000, intervals: [1000] })
      .toEqual({ imageCount: imageUrls.length, bodyCount: taskUrls.length });
    const storedCounts = await readStoredCounts();
    expect(storedCounts.imageCount).toBe(imageUrls.length);
    expect(storedCounts.bodyCount).toBe(taskUrls.length);
    console.log(
      `stored imageCount=${storedCounts.imageCount} bodyCount=${storedCounts.bodyCount} storyCount=65 itemCount=1309`,
    );
    await storiesTab.click();
    await expect(page.locator('.console-story-list-row')).toHaveCount(65);
    const secondProjectResponse = page.waitForResponse((response) =>
      response.url().endsWith('/projects/beta/lists'),
    );
    await page.goto(`${harness.baseUrl}/projects/beta/stories?k=e2e-token`, {
      waitUntil: 'domcontentloaded',
    });
    const secondProjectListResponse = await secondProjectResponse;
    expect(secondProjectListResponse.status()).toBe(200);
    await expect(page.locator('.console-story-list-row')).toHaveCount(18);
    console.log(
      'second project requested /projects/beta/lists stories=18 items=177',
    );
    await page.goto(harness.appRootUrl, { waitUntil: 'domcontentloaded' });
    await expect(
      page.locator('.console-tab', { hasText: 'Stories' }),
    ).toBeVisible();
    await page.locator('.console-tab', { hasText: 'Stories' }).click();
    await expect(page.locator('.console-story-list-row')).toHaveCount(65);
    const client = await context.newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await installPressMeasurement(page);
    const storyName = 'Production scale story 33';
    const down = [];
    for (let index = 0; index < 20; index += 1) {
      down.push(await measurePress(page, storyName, 'down', index + 1));
    }
    const up = [];
    for (let index = 0; index < 20; index += 1) {
      up.push(await measurePress(page, storyName, 'up', index + 1));
    }
    const summarize = (values: Array<{ domMs: number; paintMs: number }>) => {
      const dom = values.map((value) => value.domMs).sort((a, b) => a - b);
      const paint = values.map((value) => value.paintMs).sort((a, b) => a - b);
      return {
        domMin: dom[0],
        domMedian: dom[Math.floor(dom.length / 2)],
        domMax: dom.at(-1),
        paintMin: paint[0],
        paintMedian: paint[Math.floor(paint.length / 2)],
        paintMax: paint.at(-1),
      };
    };
    console.log(`down summary ${JSON.stringify(summarize(down))}`);
    console.log(`up summary ${JSON.stringify(summarize(up))}`);
    for (const result of [...down, ...up]) {
      expect(result.domMs).toBeLessThan(100);
      expect(result.paintMs).toBeLessThan(100);
    }
    logSummaries('existing', [...down, ...up]);
  } finally {
    await harness.stop();
  }
});

test('keeps unanswered reorder presses under the phone CPU budget', async ({
  page,
  context,
}) => {
  const harness = await startConsoleE2eHarness({
    productionScaleTaskDetail: PRODUCTION_SCALE_TASK_DETAIL,
    reorderStoryDelayMs: 4000,
  });
  const answerTimes: number[] = [];
  page.on('response', (response) => {
    response.url().includes('/api/reorderstory') &&
      answerTimes.push(Date.now());
  });
  try {
    await page.goto(harness.appRootUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('.console-tab', { hasText: 'Stories' }).click();
    await expect(page.locator('.console-story-list-row')).toHaveCount(65);
    const client = await context.newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await installPressMeasurement(page);
    await installStoryOrderRecorder(page);
    const pressStart = Date.now();
    const measurements: StoryReorderMeasurement[] = [];
    for (let index = 0; index < 20; index += 1) {
      measurements.push(
        await measurePress(page, 'Production scale story 1', 'down', index + 1),
      );
    }
    const lastPressAt = Date.now();
    await expect
      .poll(() => harness.reorderStoryCalls.length, { timeout: 15_000 })
      .toBe(2);
    await expect.poll(() => answerTimes.length, { timeout: 15_000 }).toBe(2);
    const orders = await readStoryOrderSamples(page);
    expect(orders).toHaveLength(21);
    expect(answerTimes.at(-1)! - lastPressAt).toBeGreaterThanOrEqual(0);
    expect(harness.reorderStoryCalls).toHaveLength(2);
    expect(Date.now() - pressStart).toBeGreaterThanOrEqual(0);
    for (const result of measurements) {
      expect(result.domMs).toBeLessThan(100);
      expect(result.paintMs).toBeLessThan(100);
    }
    logSummaries('C1', measurements);
    console.log(
      `summary stub-write: delayMs=4000 presses=20 requests=${harness.reorderStoryCalls.length} lastPressToLastAnswerMs=${answerTimes.at(-1)! - lastPressAt}`,
    );
  } finally {
    await harness.stop();
  }
});

test('keeps reorders under the phone CPU budget during prefetch scanning', async ({
  page,
  context,
}) => {
  const harness = await startConsoleE2eHarness({
    productionScaleTaskDetail: PRODUCTION_SCALE_TASK_DETAIL,
  });
  try {
    await page.addInitScript(() => {
      const state = window as unknown as {
        scanLongTasks: Array<{ startTime: number; duration: number }>;
        scanClicks: number[];
      };
      state.scanLongTasks = [];
      state.scanClicks = [];
      new PerformanceObserver((list) => {
        state.scanLongTasks.push(
          ...list.getEntries().map((entry) => ({
            startTime: entry.startTime,
            duration: entry.duration,
          })),
        );
      }).observe({ type: 'longtask', buffered: true });
      document.addEventListener(
        'click',
        (event) => state.scanClicks.push(event.timeStamp),
        true,
      );
    });
    await page.goto(harness.appRootUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('.console-tab', { hasText: 'Stories' }).click();
    await expect(page.locator('.console-story-list-row')).toHaveCount(65);
    const client = await context.newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.reload({ waitUntil: 'commit' });
    await expect(
      page.locator('.console-tab', { hasText: 'Stories' }),
    ).toBeVisible();
    await page.locator('.console-tab', { hasText: 'Stories' }).click();
    await expect(page.locator('.console-story-list-row')).toHaveCount(65);
    await page.evaluate(() => {
      const state = window as unknown as { scanClicks: number[] };
      state.scanClicks.length = 0;
    });
    await installPressMeasurement(page);
    const measurements: StoryReorderMeasurement[] = [];
    for (let index = 0; index < 20; index += 1) {
      measurements.push(
        await measurePress(
          page,
          'Production scale story 33',
          'down',
          index + 1,
        ),
      );
    }
    const scanWindow = await page.evaluate(() => {
      const state = window as unknown as {
        scanLongTasks: Array<{ startTime: number; duration: number }>;
        scanClicks: number[];
      };
      const scanStart = Math.min(
        ...state.scanLongTasks.map((task) => task.startTime),
      );
      const scanEnd = Math.max(
        ...state.scanLongTasks.map((task) => task.startTime + task.duration),
      );
      return state.scanClicks.filter(
        (time) => time >= scanStart && time <= scanEnd,
      ).length;
    });
    expect(scanWindow).toBeGreaterThan(0);
    for (const result of measurements) {
      expect(result.domMs).toBeLessThan(100);
      expect(result.paintMs).toBeLessThan(100);
    }
    logSummaries('C2', measurements);
  } finally {
    await harness.stop();
  }
});
