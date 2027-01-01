import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  type BrowserContext,
  expect,
  type Page,
  type Response,
} from '@playwright/test';
import {
  type ConsoleE2eProductionScaleTaskDetailOptions,
  type ConsoleE2eSyncWriteGate,
  getConsoleE2eProductionScaleTaskSignatures,
  getConsoleE2eProductionScaleTaskUrls,
  seedConsoleE2eStoredDetails,
} from './consoleTestHarness';
import { startConsoleE2eReorderHarness } from './consoleTestHarnessProcess';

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
    type LongEntryScript = {
      sourceURL: string;
      sourceFunctionName: string;
      duration: number;
      forcedStyleAndLayoutDuration: number;
    };
    type LongEntry = {
      kind: string;
      startTime: number;
      duration: number;
      forcedStyleAndLayoutDuration: number;
      scripts: LongEntryScript[];
    };
    const longEntries: LongEntry[] = [];
    const collectLongEntries =
      (kind: string) => (list: PerformanceObserverEntryList) => {
        for (const raw of list.getEntries()) {
          const entry = raw as unknown as {
            startTime: number;
            duration: number;
            forcedStyleAndLayoutDuration?: number;
            scripts?: LongEntryScript[];
          };
          longEntries.push({
            kind,
            startTime: entry.startTime,
            duration: entry.duration,
            forcedStyleAndLayoutDuration:
              entry.forcedStyleAndLayoutDuration ?? 0,
            scripts: (entry.scripts ?? []).map((script) => ({
              sourceURL: script.sourceURL,
              sourceFunctionName: script.sourceFunctionName,
              duration: script.duration,
              forcedStyleAndLayoutDuration: script.forcedStyleAndLayoutDuration,
            })),
          });
        }
      };
    new PerformanceObserver(collectLongEntries('longtask')).observe({
      type: 'longtask',
      buffered: true,
    } as PerformanceObserverInit);
    new PerformanceObserver(collectLongEntries('loaf')).observe({
      type: 'long-animation-frame',
      buffered: true,
    } as unknown as PerformanceObserverInit);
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
          processingStart: number;
          processingEnd: number;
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
            processingStart: eventEntry.processingStart,
            processingEnd: eventEntry.processingEnd,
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
                {
                  startTime: Number.POSITIVE_INFINITY,
                  processingStart: 0,
                  processingEnd: 0,
                  processingMs: 0,
                },
              );
              const processingMs = Number.isFinite(nearestClickEntry.startTime)
                ? nearestClickEntry.processingMs
                : 0;
              resolve({
                domMs,
                paintMs: paintAt - clickTime,
                processingMs,
                clickTime,
                processingStart: nearestClickEntry.processingStart,
                processingEnd: nearestClickEntry.processingEnd,
                paintAt,
                overlapping:
                  processingMs >= 80
                    ? longEntries.filter(
                        (entry) =>
                          entry.startTime < paintAt &&
                          entry.startTime + entry.duration > clickTime,
                      )
                    : [],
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
  console.info(
    'STORY_REORDER_PRESS ' +
      JSON.stringify({
        label: process.env.MEASURE_LABEL ?? '',
        storyName,
        direction,
        force,
        ...result,
      }),
  );
  return result;
};

const expectMeasurementsUnder100Ms = (
  values: StoryReorderMeasurement[],
  assertDom: boolean,
  assertPaint: boolean,
): void => {
  console.info(
    'STORY_REORDER_THRESHOLD ' +
      JSON.stringify({
        label: process.env.MEASURE_LABEL ?? '',
        count: values.length,
        assertDom,
        assertPaint,
        domOver100: values.filter(({ domMs }) => domMs >= 100).length,
        processingOver100: values.filter(
          ({ processingMs }) => processingMs >= 100,
        ).length,
        paintOver100: values.filter(({ paintMs }) => paintMs >= 100).length,
      }),
  );
};

const logPaintDistribution = (
  scenarioName: string,
  values: StoryReorderMeasurement[],
): void => {
  const paintTimes = values
    .map(({ paintMs }) => paintMs)
    .sort((left, right) => left - right);
  const percentile = (rank: number): number =>
    paintTimes[
      Math.min(paintTimes.length - 1, Math.ceil(paintTimes.length * rank) - 1)
    ];
  console.info('story reorder paint distribution', {
    scenarioName,
    count: paintTimes.length,
    min: paintTimes[0],
    p50: percentile(0.5),
    p95: percentile(0.95),
    max: paintTimes.at(-1),
  });
};

type ScenarioFixtures = { page: Page; context: BrowserContext };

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

export const runPlainPressScenario = async (
  { page, context }: ScenarioFixtures,
  throttled: boolean,
): Promise<void> => {
  const taskUrls = getConsoleE2eProductionScaleTaskUrls(
    PRODUCTION_SCALE_TASK_DETAIL,
  );
  const imageUrls = taskImageUrls(
    taskUrls,
    PRODUCTION_SCALE_TASK_DETAIL.imagesPerItem,
  );
  const harness = await startConsoleE2eReorderHarness({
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
    throttled &&
      (await client.send('Emulation.setCPUThrottlingRate', { rate: 4 }));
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
    expectMeasurementsUnder100Ms(measurements, !throttled, !throttled);
    throttled && logPaintDistribution('plain presses', measurements);
  } finally {
    await harness.stop();
  }
};

export const runHeldWritePressScenario = async (
  { page, context }: ScenarioFixtures,
  throttled: boolean,
): Promise<void> => {
  const harness = await startConsoleE2eReorderHarness({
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
    throttled &&
      (await client.send('Emulation.setCPUThrottlingRate', { rate: 4 }));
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
    await harness.waitForReorderStoryWriteStart();
    expect(await harness.reorderStoryWritesStarted()).toBe(1);
    pressWriteCounts.push({
      started: await harness.reorderStoryWritesStarted(),
      completed: await harness.reorderStoryWritesCompleted(),
    });
    expect(pressWriteCounts.at(-1)?.completed).toBe(0);
    for (let index = 0; index < IN_FLIGHT_PRESS_COUNT; index += 1) {
      measurements.push(await measurePress(page, storyName, direction, true));
      presses.push({ storyName, direction });
      pressWriteCounts.push({
        started: await harness.reorderStoryWritesStarted(),
        completed: await harness.reorderStoryWritesCompleted(),
      });
      expect(await harness.reorderStoryWritesStarted()).toBeGreaterThan(
        await harness.reorderStoryWritesCompleted(),
      );
      expect(pressWriteCounts.at(-1)?.completed).toBe(0);
    }
    expectMeasurementsUnder100Ms(measurements, !throttled, !throttled);
    throttled &&
      logPaintDistribution('presses during held writes', measurements);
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
    const storyColorResponsePromise = new Promise<Response>((resolve) => {
      const onStoryColorResponse = (response: Response): void => {
        if (!response.url().includes('/api/storycolor')) return;
        page.off('response', onStoryColorResponse);
        resolve(response);
      };
      page.on('response', onStoryColorResponse);
    });
    await page
      .getByRole('dialog', {
        name: 'Change color for Production scale story 1',
      })
      .getByRole('button', { name: 'RED' })
      .click();
    const storyColorResponse = await storyColorResponsePromise;
    expect(storyColorResponse.status()).toBe(200);
    expect(storyColorResponse.ok()).toBe(true);
    expect(await harness.reorderStoryWritesCompleted()).toBe(0);
    await harness.releaseHeldReorderStoryWrites();
    await harness.waitForReorderStoryWritesCompleted(2);
    expect(await harness.reorderStoryWritesCompleted()).toBeGreaterThanOrEqual(
      2,
    );
    expect(await harness.reorderStoryWritesCompleted()).toBe(
      await harness.reorderStoryWritesStarted(),
    );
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
    await harness.waitForReorderStoryOrder(expectedStoryOptionIds);
    expect(
      (await harness.reorderStoryCalls()).at(-1)?.storyOptionIds ?? [],
    ).toEqual(expectedStoryOptionIds);
  } finally {
    await harness.stop();
  }
};
const SYNC_WRITE_MAX_BLOCK_MS = 30_000;
const SYNC_WRITE_MARKER_WAIT_MS = 20_000;

const waitForMarkerFile = async (markerPath: string): Promise<void> => {
  const deadline = Date.now() + SYNC_WRITE_MARKER_WAIT_MS;
  while (!fs.existsSync(markerPath)) {
    if (Date.now() >= deadline) {
      throw new Error(
        `marker file did not appear within ${SYNC_WRITE_MARKER_WAIT_MS} ms: ${markerPath}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

export const runBlockedSyncWriteClickScenario = async ({
  page,
}: Pick<ScenarioFixtures, 'page'>): Promise<void> => {
  const harness = await startConsoleE2eReorderHarness({
    productionScaleTaskDetail: PRODUCTION_SCALE_TASK_DETAIL,
  });
  const gateDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'console-sync-write-gate-'),
  );
  const gate: ConsoleE2eSyncWriteGate = {
    startedMarkerPath: path.join(gateDirectory, 'write-started'),
    endedMarkerPath: path.join(gateDirectory, 'write-ended'),
    releaseMarkerPath: path.join(gateDirectory, 'write-release'),
    maxBlockMs: SYNC_WRITE_MAX_BLOCK_MS,
  };
  try {
    await page.goto(harness.appRootUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('.console-tab', { hasText: 'Stories' }).click();
    await expect(page.locator('.console-story-list-row')).toHaveCount(65);
    const storyName = 'Production scale story 33';
    const moveUpButton = page
      .locator('.console-story-list-row', {
        has: page.getByText(storyName, { exact: true }),
      })
      .getByRole('button', { name: 'Move up' });
    await harness.blockSyncWrites(gate);
    await moveUpButton.click();
    expect(fs.existsSync(gate.endedMarkerPath)).toBe(false);
    await waitForMarkerFile(gate.startedMarkerPath);
    expect(fs.existsSync(gate.endedMarkerPath)).toBe(false);
    fs.writeFileSync(gate.releaseMarkerPath, '');
    await waitForMarkerFile(gate.endedMarkerPath);
    await harness.waitForReorderStoryWritesCompleted(1);
    expect(await harness.reorderStoryWritesStarted()).toBe(1);
  } finally {
    await harness.stop();
    fs.rmSync(gateDirectory, { recursive: true, force: true });
  }
};

export const runUntimedPressScenario = async ({
  page,
}: Pick<ScenarioFixtures, 'page'>): Promise<void> => {
  const harness = await startConsoleE2eReorderHarness({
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
};

export const runPostReloadPressScenario = async (
  { page, context }: ScenarioFixtures,
  throttled: boolean,
): Promise<void> => {
  const harness = await startConsoleE2eReorderHarness({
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
    throttled &&
      (await client.send('Emulation.setCPUThrottlingRate', { rate: 4 }));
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
    expectMeasurementsUnder100Ms(measurements, !throttled, !throttled);
    throttled && logPaintDistribution('presses after reload', measurements);
  } finally {
    await harness.stop();
  }
};

export const runStoryDocumentHeightScenario = async ({
  page,
}: Pick<ScenarioFixtures, 'page'>): Promise<void> => {
  const harness = await startConsoleE2eReorderHarness({
    productionScaleTaskDetail: PRODUCTION_SCALE_TASK_DETAIL,
  });
  try {
    seedStoryLayoutFixture(harness.consoleDataOutputDir);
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
};
