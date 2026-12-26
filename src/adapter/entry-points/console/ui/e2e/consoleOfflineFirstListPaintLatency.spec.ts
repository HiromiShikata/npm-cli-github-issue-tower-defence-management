import { expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const STORED_ROW_COUNT = 80;
const EXECUTIVE_SUMMARY_LENGTH = 2_500;

test('paints a production-scale stored list before a stalled list response', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    openedItemPriorityLoad: {
      itemCount: STORED_ROW_COUNT,
      bodyDelayMs: 0,
      commentDelayMs: 0,
      imagesPerItem: 0,
      commentsPerItem: 2,
    },
    offlineFirstListExecutiveSummaryLength: EXECUTIVE_SUMMARY_LENGTH,
  });
  let listResponseReceived = false;
  try {
    await page.addInitScript(() => {
      const timing = {
        firstAppRenderAt: null as number | null,
        rowsPaintedAt: null as number | null,
      };
      new MutationObserver(() => {
        const rootElement = document.querySelector('#root');
        if (
          timing.firstAppRenderAt === null &&
          rootElement !== null &&
          rootElement.firstElementChild !== null
        ) {
          timing.firstAppRenderAt = performance.now();
        }
      }).observe(document, {
        childList: true,
        subtree: true,
      });
      const recordRowsPaint = (): void => {
        if (timing.rowsPaintedAt !== null) {
          return;
        }
        if (document.querySelector('.console-list-row') === null) {
          requestAnimationFrame(recordRowsPaint);
          return;
        }
        requestAnimationFrame(() => {
          setTimeout(() => {
            timing.rowsPaintedAt = performance.now();
          }, 0);
        });
      };
      recordRowsPaint();
      Object.assign(window, { __consoleOfflineFirstListPaintTiming: timing });
    });
    await page.goto(harness.appUrl);
    await expect(page.locator('.console-list-row')).toHaveCount(
      STORED_ROW_COUNT,
    );
    await expect(
      page.locator('.console-item-executive-summary').first(),
    ).toHaveText(/production-scale summary/);

    page.on('response', (response) => {
      if (response.url().includes('/projects/acme/lists')) {
        listResponseReceived = true;
      }
    });
    await page.route('**/projects/acme/lists*', async () => {
      await new Promise<void>(() => undefined);
    });
    const paintDeltasMs: number[] = [];
    for (let reloadNumber = 0; reloadNumber < 5; reloadNumber += 1) {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.locator('.console-list-row')).toHaveCount(
        STORED_ROW_COUNT,
      );
      await expect(
        page.locator('.console-item-executive-summary').first(),
      ).toHaveText(/production-scale summary/);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const timing = (
              window as Window & {
                __consoleOfflineFirstListPaintTiming?: {
                  firstAppRenderAt: number | null;
                  rowsPaintedAt: number | null;
                };
              }
            ).__consoleOfflineFirstListPaintTiming;
            return timing?.rowsPaintedAt ?? null;
          }),
        )
        .not.toBeNull();
      const paintDeltaMs = await page.evaluate(() => {
        const timing = (
          window as Window & {
            __consoleOfflineFirstListPaintTiming?: {
              firstAppRenderAt: number | null;
              rowsPaintedAt: number | null;
            };
          }
        ).__consoleOfflineFirstListPaintTiming;
        if (
          timing?.firstAppRenderAt === null ||
          timing?.firstAppRenderAt === undefined ||
          timing.rowsPaintedAt === null ||
          timing.rowsPaintedAt === undefined
        ) {
          return null;
        }
        return timing.rowsPaintedAt - timing.firstAppRenderAt;
      });
      expect(listResponseReceived).toBe(false);
      expect(paintDeltaMs).not.toBeNull();
      paintDeltasMs.push(paintDeltaMs as number);
      console.log(`stored-list-paint-ms=${paintDeltaMs}`);
    }
    const minimumPaintDeltaMs = Math.min(...paintDeltasMs);
    console.log(`stored-list-paint-min-ms=${minimumPaintDeltaMs}`);
    expect(minimumPaintDeltaMs).toBeLessThanOrEqual(100);
  } finally {
    await harness.stop();
  }
});
