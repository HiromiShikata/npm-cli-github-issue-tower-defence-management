import { devices, expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const IMAGE_DISPLAY_BUDGET_MS = 200;

test.use({ ...devices['Pixel 7'] });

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
    await page.goto(harness.appRootUrl);
    await page.waitForFunction(
      () => navigator.serviceWorker.controller !== null,
    );
    await page.reload();
    const row = page.locator('.console-item-row').first();
    await expect(row).toBeVisible();

    await row.click();
    await page
      .locator('.console-panel-toggle', { hasText: 'Description' })
      .click();
    const storedImages = page.locator('.console-detail img');
    await expect(storedImages).toHaveCount(10);
    await expect
      .poll(() =>
        storedImages.evaluateAll((images) =>
          images.every(
            (image) =>
              (image as HTMLImageElement).complete &&
              (image as HTMLImageElement).naturalWidth > 0,
          ),
        ),
      )
      .toBe(true);

    await page.goto(harness.appRootUrl);
    await page.waitForFunction(
      () => navigator.serviceWorker.controller !== null,
    );
    await expect(row).toBeVisible();
    await page.evaluate(() => {
      Object.assign(window, {
        openedStoredImageClickedAt: null,
        openedStoredImageLoadedAt: null,
      });
      document.addEventListener(
        'click',
        (event) => {
          event.target instanceof Element &&
            (event.target.closest('.console-item-row') !== null ||
              event.target.closest('.console-panel-toggle') !== null) &&
            Object.assign(window, {
              openedStoredImageClickedAt: performance.now(),
              openedStoredImageLoadedAt: null,
            });
        },
        true,
      );
      document.addEventListener(
        'load',
        (event) => {
          const image = event.target;
          const state = window as unknown as Window & {
            openedStoredImageClickedAt: number | null;
            openedStoredImageLoadedAt: number | null;
          };
          image instanceof HTMLImageElement &&
            image.complete &&
            image.naturalWidth > 0 &&
            image.closest('.console-detail') !== null &&
            state.openedStoredImageClickedAt !== null &&
            Object.assign(state, {
              openedStoredImageLoadedAt:
                state.openedStoredImageLoadedAt ?? performance.now(),
            });
        },
        true,
      );
    });
    await row.click();
    await page
      .locator('.console-panel-toggle', { hasText: 'Description' })
      .click();
    const elapsedMs = await page.evaluate(async () => {
      const state = window as unknown as Window & {
        openedStoredImageClickedAt: number | null;
        openedStoredImageLoadedAt: number | null;
      };
      await new Promise<void>((resolve) => {
        const deadline = performance.now() + 2000;
        const poll = (): void => {
          state.openedStoredImageLoadedAt !== null ||
          performance.now() >= deadline
            ? resolve()
            : requestAnimationFrame(poll);
        };
        poll();
      });
      return state.openedStoredImageLoadedAt === null ||
        state.openedStoredImageClickedAt === null
        ? Number.POSITIVE_INFINITY
        : state.openedStoredImageLoadedAt - state.openedStoredImageClickedAt;
    });
    console.log(`opened-stored-image-display-ms: ${elapsedMs}`);
    expect(elapsedMs).toBeLessThanOrEqual(IMAGE_DISPLAY_BUDGET_MS);
  } finally {
    await harness.stop();
  }
});
