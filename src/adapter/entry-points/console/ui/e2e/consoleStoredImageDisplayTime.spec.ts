import { expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const IMAGE_URL =
  'https://github.com/user-attachments/assets/stored-image-display-time';
const IMAGE_DISPLAY_BUDGET_MS = 200;

test('displays a stored comment image within 200 ms after opening an item', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    openedItemPriorityLoad: {
      itemCount: 1,
      commentDelayMs: 0,
      bodyDelayMs: 0,
      imagesPerItem: 0,
      imageDelayMs: 0,
    },
    getIssueOrPullRequestComments: async () => [
      {
        id: 1,
        author: 'fixture',
        body: `![stored image](<${IMAGE_URL}>)`,
        createdAt: new Date('2026-06-18T00:00:00.000Z'),
      },
    ],
  });
  try {
    await page.goto(harness.appUrl);
    const row = page.locator('.console-item-row').first();
    await expect(row).toBeVisible();

    await row.click();
    const image = page.locator('.console-comment img');
    await expect(image).toHaveJSProperty('complete', true);
    await expect
      .poll(() =>
        image.evaluate((element) => (element as HTMLImageElement).naturalWidth),
      )
      .toBeGreaterThan(0);
    await expect
      .poll(() => harness.loadStats().githubImageFetches)
      .toBeGreaterThan(0);

    await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
    await page.locator('.console-tab', { hasText: 'Queued' }).click();
    await expect(row).toBeVisible();

    const imageFetchesBeforeReopen = harness.loadStats().githubImageFetches;
    await page.route('**/api/img**', (route) => route.abort());
    await page.evaluate(() => {
      const state = { elapsedMs: Number.NaN };
      Object.assign(window, { storedImageDisplayTiming: state });
      document.querySelector('.console-item-row')?.addEventListener(
        'click',
        (event) => {
          const clickedAt = event.timeStamp;
          const record = () => {
            if (Number.isFinite(state.elapsedMs)) return;
            const storedImage = document.querySelector<HTMLImageElement>(
              '.console-comment img',
            );
            storedImage?.complete &&
              storedImage.naturalWidth > 0 &&
              !storedImage.hidden &&
              Object.assign(state, {
                elapsedMs: performance.now() - clickedAt,
              });
          };
          document.addEventListener('load', record, true);
          new MutationObserver(record).observe(document, {
            childList: true,
            subtree: true,
            attributes: true,
          });
          record();
        },
        { once: true },
      );
    });

    await row.click();
    const timingHandle = await page.waitForFunction(() => {
      const elapsedMs = (
        window as unknown as Window & {
          storedImageDisplayTiming: { elapsedMs: number };
        }
      ).storedImageDisplayTiming.elapsedMs;
      return Number.isFinite(elapsedMs) && elapsedMs;
    });
    const elapsedMs = Number(await timingHandle.jsonValue());
    console.log(`stored-image-display-after-click-ms: ${elapsedMs}`);
    expect(elapsedMs).toBeLessThanOrEqual(IMAGE_DISPLAY_BUDGET_MS);
    expect(harness.loadStats().githubImageFetches).toBe(
      imageFetchesBeforeReopen,
    );
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await harness.stop();
  }
});
