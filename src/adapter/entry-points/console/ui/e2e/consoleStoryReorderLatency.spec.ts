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
  const sourceItems = snapshot.stories.flatMap((story) => story.items ?? []);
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
    `${storyName}: dom=${result.domMs.toFixed(2)}ms paint=${result.paintMs.toFixed(2)}ms`,
  );
  return result;
};

test('reorders production-sized story lists under the phone CPU budget', async ({
  page,
  context,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    seedProject(
      harness.consoleDataOutputDir,
      'acme',
      65,
      1309,
      'Production scale',
    );
    seedProject(
      harness.consoleDataOutputDir,
      'beta',
      18,
      177,
      'Second project',
    );
    await page.goto(harness.appRootUrl);
    const storiesTab = page.locator('.console-tab', { hasText: 'Stories' });
    await expect(storiesTab).not.toHaveAttribute('aria-busy', 'true');
    await storiesTab.click();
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
    for (const result of [...down, ...up]) {
      expect(result.domMs).toBeLessThan(100);
      expect(result.paintMs).toBeLessThan(100);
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
  } finally {
    await harness.stop();
  }
});
