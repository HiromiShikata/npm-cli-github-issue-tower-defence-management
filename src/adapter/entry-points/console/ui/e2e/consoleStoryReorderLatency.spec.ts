import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  type ConsoleE2eProductionScaleTaskDetailOptions,
  getConsoleE2eProductionScaleTaskSignatures,
  getConsoleE2eProductionScaleTaskUrls,
  seedConsoleE2eStoredDetails,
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

const IN_FLIGHT_PRESS_COUNT = 20;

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
        processingMs: number;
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
        const clickProcessingEntries: Array<{
          startTime: number;
          processingMs: number;
        }> = [];
        const recordClickEntry = (entry: PerformanceEntry) => {
          if (entry.name !== 'click') return;
          const eventEntry = entry as PerformanceEntry & {
            processingStart: number;
            processingEnd: number;
          };
          clickProcessingEntries.push({
            startTime: eventEntry.startTime,
            processingMs: eventEntry.processingEnd - eventEntry.processingStart,
          });
        };
        const eventTimingObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) recordClickEntry(entry);
        });
        eventTimingObserver.observe({
          type: 'event',
          durationThreshold: 16,
          buffered: true,
        } as PerformanceObserverInit);
        const finish = () => {
          const domMs = performance.now() - clickTime;
          requestAnimationFrame(() =>
            setTimeout(() => {
              const paintAt = performance.now();
              for (const entry of eventTimingObserver.takeRecords())
                recordClickEntry(entry);
              eventTimingObserver.disconnect();
              const nearestClickEntry = clickProcessingEntries.reduce(
                (nearest, entry) =>
                  Math.abs(entry.startTime - clickTime) <
                  Math.abs(nearest.startTime - clickTime)
                    ? entry
                    : nearest,
                { startTime: Number.POSITIVE_INFINITY, processingMs: 0 },
              );
              resolve({
                domMs,
                paintMs: paintAt - clickTime,
                processingMs: Number.isFinite(nearestClickEntry.startTime)
                  ? nearestClickEntry.processingMs
                  : 0,
              });
            }, 0),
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

type StoryReorderMeasurement = {
  domMs: number;
  paintMs: number;
  processingMs: number;
};

const measurePress = async (
  page: import('@playwright/test').Page,
  storyName: string,
  direction: 'up' | 'down',
  force = false,
) => {
  const promise = page.evaluate(
    ({ name, moveDirection }) => {
      const measure = (
        window as unknown as {
          measureStoryReorder: (
            value: string,
            direction: 'up' | 'down',
          ) => Promise<StoryReorderMeasurement>;
        }
      ).measureStoryReorder;
      return measure(name, moveDirection);
    },
    { name: storyName, moveDirection: direction },
  );
  const storyRow = page.locator('.console-story-list-row').filter({
    has: page.locator('.console-storytag').filter({
      hasText: new RegExp(
        `^${storyName.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}$`,
      ),
    }),
  });
  const button = storyRow.getByRole('button', {
    name: direction === 'up' ? 'Move up' : 'Move down',
  });
  if (force) {
    await button.evaluate((element) => (element as HTMLButtonElement).click());
  } else {
    await button.click();
  }
  const result = await promise;
  return result;
};

const expectAllMeasurementsUnder100Ms = (
  values: StoryReorderMeasurement[],
): void => {
  expect(values.filter((value) => value.domMs >= 100)).toHaveLength(0);
  expect(values.filter((value) => value.processingMs >= 100)).toHaveLength(0);
};

const expectPressPaintP95Under100Ms = (
  values: StoryReorderMeasurement[],
): void => {
  const sortedPaintTimes = values
    .map((value) => value.paintMs)
    .sort((left, right) => left - right);
  const nearestRankIndex = Math.ceil(sortedPaintTimes.length * 0.95) - 1;
  expect(sortedPaintTimes[nearestRankIndex]).toBeLessThan(100);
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

const seedStoryLayoutFixture = (consoleDataOutputDir: string): void => {
  const filePath = path.join(
    consoleDataOutputDir,
    'acme',
    'stories',
    'list.json',
  );
  const snapshot = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
    stories: Array<{ storyName: string; description?: string; color: string }>;
    storyColors: Record<string, { color: string }>;
  };
  const descriptions = snapshot.stories.map((_, index) =>
    index % 3 === 0
      ? `Short fictional story ${index + 1}.`
      : index % 3 === 1
        ? `Medium fictional story ${index + 1} describes a review checkpoint and its next action for the team.`
        : `Long fictional story ${index + 1} describes the observed behavior, the collected evidence, the operational context, the dependency decision, the rollout checkpoint, and the next action for the team. `.repeat(
            5,
          ),
  );
  const archivedStoryNames = new Set(
    snapshot.stories
      .filter((_, index) => index % 13 === 0)
      .map((story) => story.storyName),
  );
  const stories = snapshot.stories.map((story, index) => ({
    ...story,
    color: archivedStoryNames.has(story.storyName) ? 'GRAY' : story.color,
    description: descriptions[index],
  }));
  const storyColors = Object.fromEntries(
    Object.entries(snapshot.storyColors).map(([storyName, storyColor]) => [
      storyName,
      {
        ...storyColor,
        color: archivedStoryNames.has(storyName) ? 'GRAY' : storyColor.color,
      },
    ]),
  );
  fs.writeFileSync(
    filePath,
    JSON.stringify({ ...snapshot, stories, storyColors }),
  );
};

const readStoryScrollHeight = (
  page: import('@playwright/test').Page,
  forceVisible: boolean,
): Promise<number> =>
  page.evaluate((shouldForceVisible) => {
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>('.console-story-list-row'),
    );
    if (!shouldForceVisible) {
      return (
        document.querySelector<HTMLElement>('.console-list-screen')
          ?.scrollHeight ?? 0
      );
    }
    rows.forEach((row) => {
      row.style.setProperty('content-visibility', 'visible');
    });
    const height =
      document.querySelector<HTMLElement>('.console-list-screen')
        ?.scrollHeight ?? 0;
    rows.forEach((row) => {
      row.style.removeProperty('content-visibility');
    });
    return height;
  }, forceVisible);

const readOffscreenStoryContentVisibilities = (
  page: import('@playwright/test').Page,
): Promise<string[]> =>
  page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>('.console-story-list-row'),
    )
      .filter((row) => {
        const bounds = row.getBoundingClientRect();
        return bounds.top >= window.innerHeight || bounds.bottom <= 0;
      })
      .map((row) => getComputedStyle(row).contentVisibility),
  );

test('plain presses stay under the phone CPU budget', async ({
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
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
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
    await seedConsoleE2eStoredDetails(
      page,
      getConsoleE2eProductionScaleTaskSignatures(PRODUCTION_SCALE_TASK_DETAIL),
      imageUrls,
      PRODUCTION_SCALE_TASK_DETAIL.imageBytes,
    );
    const storedCounts = await readStoredCounts();
    expect(storedCounts.imageCount).toBe(imageUrls.length);
    expect(storedCounts.bodyCount).toBe(taskUrls.length);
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
      down.push(await measurePress(page, storyName, 'down'));
    }
    const up = [];
    for (let index = 0; index < 20; index += 1) {
      up.push(await measurePress(page, storyName, 'up'));
    }
    expectAllMeasurementsUnder100Ms([...down, ...up]);
    expectPressPaintP95Under100Ms([...down, ...up]);
  } finally {
    await harness.stop();
  }
});

test('plain presses without CPU throttling paint under 100 ms', async ({
  page,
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
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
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
    await seedConsoleE2eStoredDetails(
      page,
      getConsoleE2eProductionScaleTaskSignatures(PRODUCTION_SCALE_TASK_DETAIL),
      imageUrls,
      PRODUCTION_SCALE_TASK_DETAIL.imageBytes,
    );
    const storedCounts = await readStoredCounts();
    expect(storedCounts.imageCount).toBe(imageUrls.length);
    expect(storedCounts.bodyCount).toBe(taskUrls.length);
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
    await page.goto(harness.appRootUrl, { waitUntil: 'domcontentloaded' });
    await expect(
      page.locator('.console-tab', { hasText: 'Stories' }),
    ).toBeVisible();
    await page.locator('.console-tab', { hasText: 'Stories' }).click();
    await expect(page.locator('.console-story-list-row')).toHaveCount(65);
    await installPressMeasurement(page);
    const storyName = 'Production scale story 33';
    const down = [];
    for (let index = 0; index < 20; index += 1) {
      down.push(await measurePress(page, storyName, 'down'));
    }
    const up = [];
    for (let index = 0; index < 20; index += 1) {
      up.push(await measurePress(page, storyName, 'up'));
    }
    const measurements = [...down, ...up];
    expectAllMeasurementsUnder100Ms(measurements);
    expect(measurements.every(({ paintMs }) => paintMs < 100)).toBe(true);
  } finally {
    await harness.stop();
  }
});

test('presses during in-flight writes stay under the phone CPU budget', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const harness = await startConsoleE2eHarness({
    productionScaleTaskDetail: PRODUCTION_SCALE_TASK_DETAIL,
    holdReorderStoryWrites: true,
  });
  try {
    await page.goto(harness.appRootUrl, { waitUntil: 'domcontentloaded' });
    const storiesTabForRun = page.locator('.console-tab', {
      hasText: 'Stories',
    });
    await expect(storiesTabForRun).not.toHaveAttribute('aria-busy', 'true');
    await storiesTabForRun.click();
    await expect(page.locator('.console-story-list-row')).toHaveCount(65);
    const client = await context.newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await installPressMeasurement(page);
    const initialOrder = await page
      .locator('.console-story-list-row .console-storytag')
      .allTextContents();
    const presses: { storyName: string; direction: 'up' | 'down' }[] = [];
    const pressWriteCounts: { started: number; completed: number }[] = [];
    const storyName = 'Production scale story 1';
    const direction = 'down' as const;
    const measurements: StoryReorderMeasurement[] = [
      await measurePress(page, storyName, direction, true),
    ];
    presses.push({ storyName, direction });
    await expect
      .poll(() => harness.reorderStoryWritesStarted, { timeout: 30_000 })
      .toBe(1);
    pressWriteCounts.push({
      started: harness.reorderStoryWritesStarted,
      completed: harness.reorderStoryWritesCompleted,
    });
    expect(pressWriteCounts.at(-1)?.completed).toBe(0);
    for (let index = 0; index < IN_FLIGHT_PRESS_COUNT; index += 1) {
      measurements.push(await measurePress(page, storyName, direction, true));
      presses.push({ storyName, direction });
      pressWriteCounts.push({
        started: harness.reorderStoryWritesStarted,
        completed: harness.reorderStoryWritesCompleted,
      });
      expect(harness.reorderStoryWritesStarted).toBeGreaterThan(
        harness.reorderStoryWritesCompleted,
      );
      expect(pressWriteCounts.at(-1)?.completed).toBe(0);
    }
    expectAllMeasurementsUnder100Ms(measurements);
    expectPressPaintP95Under100Ms(measurements);
    expect(pressWriteCounts).toHaveLength(IN_FLIGHT_PRESS_COUNT + 1);
    expect(
      pressWriteCounts.every(
        ({ started, completed }) => started > completed && completed === 0,
      ),
    ).toBe(true);
    const storyRow = page.locator('.console-story-list-row').filter({
      has: page.locator('.console-storytag').filter({
        hasText: /^Production scale story 1$/,
      }),
    });
    await storyRow.getByRole('button', { name: 'More options' }).click();
    await storyRow.getByRole('menuitem', { name: 'Change color' }).click();
    const storyColorResponsePromise = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/storycolor') && response.status() === 200,
    );
    await page
      .getByRole('dialog', {
        name: 'Change color for Production scale story 1',
      })
      .getByRole('button', { name: 'RED' })
      .click();
    const storyColorResponse = await storyColorResponsePromise;
    expect(storyColorResponse.status()).toBe(200);
    expect(storyColorResponse.ok()).toBe(true);
    expect(harness.storyColorCalls).toHaveLength(1);
    expect(harness.reorderStoryWritesCompleted).toBe(0);
    harness.releaseHeldReorderStoryWrites();
    await expect
      .poll(() => harness.reorderStoryWritesCompleted)
      .toBeGreaterThanOrEqual(2);
    await expect
      .poll(() => harness.reorderStoryWritesCompleted)
      .toBe(harness.reorderStoryWritesStarted);
    const expectedOrder = [...initialOrder];
    for (const press of presses) {
      const index = expectedOrder.indexOf(press.storyName);
      const nextIndex = press.direction === 'up' ? index - 1 : index + 1;
      [expectedOrder[index], expectedOrder[nextIndex]] = [
        expectedOrder[nextIndex],
        expectedOrder[index],
      ];
    }
    const expectedStoryOptionIds = expectedOrder.map((name) => {
      const match = name.match(/Production scale story (\d+)$/);
      expect(match).not.toBeNull();
      return `prodscale${String(Number(match?.[1]) - 1).padStart(3, '0')}`;
    });
    await expect
      .poll(() => harness.reorderStoryCalls.at(-1)?.storyOptionIds ?? [], {
        timeout: 60_000,
      })
      .toEqual(expectedStoryOptionIds);
  } finally {
    await harness.stop();
  }
});
test('untimed presses keep moving the story one row up in the bare browser', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    productionScaleTaskDetail: PRODUCTION_SCALE_TASK_DETAIL,
  });
  try {
    await page.goto(harness.appRootUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('.console-tab', { hasText: 'Stories' }).click();
    await expect(page.locator('.console-story-list-row')).toHaveCount(65);
    await installStoryOrderRecorder(page);
    const storyName = 'Production scale story 33';
    for (let index = 0; index < IN_FLIGHT_PRESS_COUNT; index += 1) {
      await page
        .locator('.console-story-list-row', {
          has: page.getByText(storyName, { exact: true }),
        })
        .getByRole('button', { name: 'Move up' })
        .click();
    }
    const orders = await readStoryOrderSamples(page);
    const indexes = orders.map((order) => order.indexOf(storyName));
    expect(indexes).toHaveLength(IN_FLIGHT_PRESS_COUNT + 1);
    expect(
      indexes
        .slice(1)
        .every((index, position) => index === indexes[position] - 1),
    ).toBe(true);
  } finally {
    await harness.stop();
  }
});

test('presses during post-reload prefetch stay under the phone CPU budget', async ({
  page,
  context,
}) => {
  const harness = await startConsoleE2eHarness({
    productionScaleTaskDetail: PRODUCTION_SCALE_TASK_DETAIL,
  });
  try {
    await page.addInitScript(() => {
      const state = window as unknown as {
        scanClicks: number[];
        reloadScanCacheReadUrls: Array<{ url: string; time: number }>;
      };
      state.scanClicks = [];
      state.reloadScanCacheReadUrls = [];
      const originalMatch = Cache.prototype.match;
      Cache.prototype.match = function (...args) {
        state.reloadScanCacheReadUrls.push({
          url: new URL(
            args[0] instanceof Request ? args[0].url : String(args[0]),
            location.href,
          ).href,
          time: performance.now(),
        });
        return originalMatch.apply(this, args);
      };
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
    await page.reload({ waitUntil: 'commit' });
    await expect(
      page.locator('.console-tab', { hasText: 'Stories' }),
    ).toBeVisible();
    await page.locator('.console-tab', { hasText: 'Stories' }).click();
    await expect(page.locator('.console-story-list-row')).toHaveCount(65);
    await page.evaluate(() => {
      const state = window as unknown as {
        scanClicks: number[];
        reloadScanCacheReadUrls: Array<{ url: string; time: number }>;
      };
      state.scanClicks.length = 0;
      state.reloadScanCacheReadUrls.length = 0;
    });
    await installPressMeasurement(page);
    const measurements: StoryReorderMeasurement[] = [];
    for (let index = 0; index < 20; index += 1) {
      measurements.push(
        await measurePress(page, 'Production scale story 33', 'down'),
      );
    }
    const scanData = await page.evaluate(() => {
      const state = window as unknown as {
        scanClicks: number[];
        reloadScanCacheReadUrls: Array<{ url: string; time: number }>;
      };
      const scanCacheReads = state.reloadScanCacheReadUrls.filter(
        ({ url }) =>
          url.includes('/api/itembody') || url.includes('/api/comments'),
      );
      return { scanCacheReads, scanClicks: state.scanClicks };
    });
    expect(scanData.scanCacheReads.length).toBeGreaterThan(0);
    const scanStart = Math.min(
      ...scanData.scanCacheReads.map(({ time }) => time),
    );
    const scanEnd = Math.max(
      ...scanData.scanCacheReads.map(({ time }) => time),
    );
    const scanWindow = scanData.scanClicks.filter(
      (time) => time >= scanStart && time <= scanEnd,
    ).length;
    expect(scanWindow).toBeGreaterThan(0);
    expectAllMeasurementsUnder100Ms(measurements);
    expectPressPaintP95Under100Ms(measurements);
  } finally {
    await harness.stop();
  }
});

test('keeps the story document height stable while skipping off-screen rows', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    productionScaleTaskDetail: PRODUCTION_SCALE_TASK_DETAIL,
  });
  seedStoryLayoutFixture(harness.consoleDataOutputDir);
  try {
    for (const viewport of [
      { width: 412, height: 915 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto(harness.appRootUrl, { waitUntil: 'domcontentloaded' });
      await page.locator('.console-tab', { hasText: 'Stories' }).click();
      await expect(page.locator('.console-story-list-row')).toHaveCount(60);

      await expect
        .poll(async () => {
          const values = await readOffscreenStoryContentVisibilities(page);
          return values.length > 0 && values.every((value) => value === 'auto');
        })
        .toBe(true);
      const storyHeight = await readStoryScrollHeight(page, false);
      const visibleStoryHeight = await readStoryScrollHeight(page, true);
      expect(Math.abs(storyHeight - visibleStoryHeight)).toBeLessThanOrEqual(2);

      await page.getByRole('switch', { name: 'Hide archived' }).click();
      await expect(page.locator('.console-story-list-row')).toHaveCount(65);
      await expect
        .poll(async () => {
          const values = await readOffscreenStoryContentVisibilities(page);
          return values.length > 0 && values.every((value) => value === 'auto');
        })
        .toBe(true);
      const unhiddenStoryHeight = await readStoryScrollHeight(page, false);
      const unhiddenVisibleStoryHeight = await readStoryScrollHeight(
        page,
        true,
      );
      expect(
        Math.abs(unhiddenStoryHeight - unhiddenVisibleStoryHeight),
      ).toBeLessThanOrEqual(2);
      await page.getByRole('switch', { name: 'Hide archived' }).click();
      await expect(page.locator('.console-story-list-row')).toHaveCount(60);
    }
    await page.setViewportSize({ width: 412, height: 915 });
    await expect(page.locator('.console-story-list-row')).toHaveCount(60);
    const resizedStoryHeight = await readStoryScrollHeight(page, false);
    const freshPage = await page.context().newPage();
    await freshPage.setViewportSize({ width: 412, height: 915 });
    await freshPage.goto(harness.appRootUrl, { waitUntil: 'domcontentloaded' });
    await freshPage.locator('.console-tab', { hasText: 'Stories' }).click();
    await expect(freshPage.locator('.console-story-list-row')).toHaveCount(60);
    expect(resizedStoryHeight).toBe(
      await readStoryScrollHeight(freshPage, false),
    );
    await freshPage.close();
  } finally {
    await harness.stop();
  }
});
