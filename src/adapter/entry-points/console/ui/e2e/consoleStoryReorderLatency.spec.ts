import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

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
              path.join(
                consoleDataOutputDir,
                'acme',
                'stories',
                'list.json',
              ),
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

test('reorders production-sized story lists under the phone CPU budget', async ({
  page,
  context,
}) => {
  const harness = await startConsoleE2eHarness({
    productionScaleTaskDetail: {
      openItemCount: 405,
      iceboxItemCount: 484,
      doneItemCount: 355,
      storyCount: 65,
      imagesPerItem: 1,
      bodyDelayMs: 0,
      commentDelayMs: 0,
      imageDelayMs: 0,
      imageBytes: 256,
    },
  });
  try {
    seedProject(
      harness.consoleDataOutputDir,
      'beta',
      18,
      177,
      'Second project',
    );
    await page.goto(harness.appRootUrl, { waitUntil: 'domcontentloaded' });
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
    await storiesTab.click();
    await expect(page.locator('.console-story-list-row')).toHaveCount(65);
    const readStoredCounts = () =>
      page.evaluate(async () => {
        const imageCache = await caches.open('console-image-v1');
        const apiCache = await caches.open('console-api-v1');
        const [imageKeys, apiKeys] = await Promise.all([
          imageCache.keys(),
          apiCache.keys(),
        ]);
        return {
          imageCount: imageKeys.filter((request) =>
            request.url.includes('/api/img'),
          ).length,
          bodyCount: apiKeys.filter((request) =>
            request.url.includes('/api/itembody'),
          ).length,
        };
      });
    await expect
      .poll(
        async () => (await readStoredCounts()).imageCount,
        { timeout: 15_000, intervals: [100, 500, 1000] },
      )
      .toBeGreaterThan(0);
    await expect
      .poll(
        async () => (await readStoredCounts()).bodyCount,
        { timeout: 15_000, intervals: [100, 500, 1000] },
      )
      .toBeGreaterThan(0);
    const storedCounts = await readStoredCounts();
    console.log(
      `stored imageCount=${storedCounts.imageCount} bodyCount=${storedCounts.bodyCount} storyCount=65 itemCount=1309`,
    );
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
    await expect(page.locator('.console-tab', { hasText: 'Stories' })).toBeVisible();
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
  } finally {
    await harness.stop();
  }
});
