import { devices, expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

test.use({ ...devices['Pixel 7'], serviceWorkers: 'block' });

test('displays the opened stored image within 200 ms while 2450 background images prefetch', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    openedItemPriorityLoad: {
      itemCount: 245,
      backgroundTabItemCount: 0,
      imagesPerItem: 10,
      commentDelayMs: 0,
      bodyDelayMs: 0,
      imageDelayMs: 100,
    },
  });
  try {
    await page.goto(harness.appUrl);
    const row = page.locator('.console-item-row').first();
    await expect(row).toBeVisible();
    await page.evaluate(() => {
      Object.assign(window, {
        openedStoredImageClickedAt: null,
        openedStoredImageLoadedAt: null,
      });
      document.addEventListener(
        'click',
        (event) => {
          if (
            event.target instanceof Element &&
            event.target.closest('.console-item-row') !== null
          ) {
            (
              window as unknown as Window & {
                openedStoredImageClickedAt: number;
              }
            ).openedStoredImageClickedAt =
              performance.now();
          }
        },
        true,
      );
      document.addEventListener(
        'load',
        (event) => {
          const image = event.target;
          if (
            image instanceof HTMLImageElement &&
            image.complete &&
            image.naturalWidth > 0
          ) {
            const state = window as unknown as Window & {
              openedStoredImageClickedAt: number | null;
              openedStoredImageLoadedAt: number | null;
            };
            if (state.openedStoredImageClickedAt !== null)
              state.openedStoredImageLoadedAt ??= performance.now();
          }
        },
        true,
      );
    });
    await row.click();
    await page.locator('.console-panel-toggle', { hasText: 'Description' }).click();
    const elapsedMs = await page.evaluate(async () => {
      const state = window as unknown as Window & {
        openedStoredImageClickedAt: number | null;
        openedStoredImageLoadedAt: number | null;
      };
      await new Promise<void>((resolve) => {
        const deadline = performance.now() + 2000;
        const poll = (): void => {
          if (state.openedStoredImageLoadedAt !== null) {
            resolve();
          } else if (performance.now() >= deadline) {
            resolve();
          } else {
            requestAnimationFrame(poll);
          }
        };
        poll();
      });
      return state.openedStoredImageLoadedAt === null ||
        state.openedStoredImageClickedAt === null
        ? Number.POSITIVE_INFINITY
        : state.openedStoredImageLoadedAt - state.openedStoredImageClickedAt;
    });
    console.log(`opened-stored-image-display-ms: ${elapsedMs}`);
    expect(elapsedMs).toBeLessThanOrEqual(200);
  } finally {
    await harness.stop();
  }
});
