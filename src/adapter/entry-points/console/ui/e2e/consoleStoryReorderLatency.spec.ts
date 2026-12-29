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
  const storyRow = page.locator('.console-story-list-row').filter({
    has: page.locator('.console-storytag').filter({
      hasText: new RegExp(
        `^${storyName.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}$`,
      ),
    }),
  });
  await storyRow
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
      `summary ${condition} ${metric}: min=${samples[0].toFixed(2)} median=${samples[Math.floor(samples.length / 2)].toFixed(2)} max=${samples.at(-1)?.toFixed(2)} countAtOrOver100=${samples.filter((sample) => sample >= 100).length} count=${samples.length}`,
    );
  }
};

const expectAllMeasurementsUnder100Ms = (
  values: StoryReorderMeasurement[],
): void => {
  expect(values.filter((value) => value.domMs >= 100)).toHaveLength(0);
  expect(values.filter((value) => value.paintMs >= 100)).toHaveLength(0);
};

const waitForAtLeast = async (
  readValue: () => number,
  minimum: number,
  timeoutMs: number,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (readValue() < minimum && Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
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
    shouldForceVisible
      ? rows.forEach((row) => {
          row.style.setProperty('content-visibility', 'visible');
        })
      : undefined;
    return document.documentElement.scrollHeight;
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
    logSummaries('plain-down', down);
    logSummaries('plain-up', up);
    logSummaries('existing', [...down, ...up]);
    expectAllMeasurementsUnder100Ms([...down, ...up]);
  } finally {
    await harness.stop();
  }
});

test('presses during in-flight writes stay under the phone CPU budget', async ({
  page,
  context,
}) => {
  const harness = await startConsoleE2eHarness({
    productionScaleTaskDetail: PRODUCTION_SCALE_TASK_DETAIL,
    reorderStoryDelayMs: 4000,
  });
  let stubHarnessRequestCount = 0;
  const stubHarnessAnswerTimes: number[] = [];
  const isStoryMoveHarnessRequest = (url: string): boolean =>
    url.includes('/api/reorderstory');
  const isStoryMoveAnswer = (url: string): boolean =>
    url.includes('/api/reorderstory') || url.includes('/api/actionstatus');
  page.on('response', (response) => {
    isStoryMoveAnswer(response.url()) &&
      stubHarnessAnswerTimes.push(Date.now());
  });
  page.on('request', (request) => {
    const isStoryMoveRequest =
      request.method() === 'POST' && isStoryMoveHarnessRequest(request.url());
    stubHarnessRequestCount += Number(isStoryMoveRequest);
  });
  try {
    await page.goto(harness.appRootUrl, { waitUntil: 'domcontentloaded' });
    const storiesTab = page.locator('.console-tab', { hasText: 'Stories' });
    await expect(storiesTab).not.toHaveAttribute('aria-busy', 'true');
    await storiesTab.click();
    await expect(page.locator('.console-story-list-row')).toHaveCount(65);
    const client = await context.newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await installPressMeasurement(page);
    await installStoryOrderRecorder(page);
    const firstReorderRequest = new Promise<void>((resolve) => {
      const onRequest = (request: import('@playwright/test').Request): void => {
        if (!request.url().includes('/api/reorderstory')) return;
        page.off('request', onRequest);
        resolve();
      };
      page.on('request', onRequest);
    });
    await measurePress(page, 'Production scale story 1', 'down', 0);
    await firstReorderRequest;
    const pressStart = Date.now();
    const measurements: StoryReorderMeasurement[] = [];
    for (let index = 0; index < IN_FLIGHT_PRESS_COUNT; index += 1) {
      measurements.push(
        await measurePress(page, 'Production scale story 1', 'down', index + 1),
      );
    }
    const lastPressAt = Date.now();
    await waitForAtLeast(() => harness.reorderStoryCalls.length, 2, 15_000);
    await waitForAtLeast(() => stubHarnessAnswerTimes.length, 1, 15_000);
    const orders = await readStoryOrderSamples(page);
    const lastStubHarnessAnswerAt = stubHarnessAnswerTimes.at(-1);
    logSummaries('C1', measurements);
    console.log(
      `requests=${stubHarnessRequestCount} presses=${IN_FLIGHT_PRESS_COUNT + 1} last-press-to-last-answer-ms=${lastStubHarnessAnswerAt === undefined ? 'unavailable' : lastStubHarnessAnswerAt - lastPressAt}`,
    );
    expect(orders).toHaveLength(22);
    expect(lastStubHarnessAnswerAt).toBeDefined();
    expect(
      (lastStubHarnessAnswerAt ?? lastPressAt) - lastPressAt,
    ).toBeGreaterThanOrEqual(0);
    expect(harness.reorderStoryCalls.length).toBe(2);
    expect(Date.now() - pressStart).toBeGreaterThanOrEqual(0);
    expectAllMeasurementsUnder100Ms(measurements);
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
        await measurePress(
          page,
          'Production scale story 33',
          'down',
          index + 1,
        ),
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
    logSummaries('C2', measurements);
    expect(scanWindow).toBeGreaterThan(0);
    expectAllMeasurementsUnder100Ms(measurements);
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

      const storyHeight = await readStoryScrollHeight(page, false);
      const visibleStoryHeight = await readStoryScrollHeight(page, true);
      expect(Math.abs(storyHeight - visibleStoryHeight)).toBeLessThanOrEqual(2);
      const offscreenContentVisibilities =
        await readOffscreenStoryContentVisibilities(page);
      expect(offscreenContentVisibilities.length).toBeGreaterThan(0);
      expect(
        offscreenContentVisibilities.every((value) => value === 'auto'),
      ).toBe(true);

      await page.getByRole('switch', { name: 'Hide archived' }).click();
      await expect(page.locator('.console-story-list-row')).toHaveCount(65);
      const unhiddenStoryHeight = await readStoryScrollHeight(page, false);
      const unhiddenVisibleStoryHeight = await readStoryScrollHeight(
        page,
        true,
      );
      expect(
        Math.abs(unhiddenStoryHeight - unhiddenVisibleStoryHeight),
      ).toBeLessThanOrEqual(2);
      const unhiddenOffscreenContentVisibilities =
        await readOffscreenStoryContentVisibilities(page);
      expect(unhiddenOffscreenContentVisibilities.length).toBeGreaterThan(0);
      expect(
        unhiddenOffscreenContentVisibilities.every((value) => value === 'auto'),
      ).toBe(true);
    }
  } finally {
    await harness.stop();
  }
});
