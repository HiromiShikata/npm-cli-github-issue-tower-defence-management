import { devices, expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const ITEM_COUNT = 24;
const IMAGES_PER_ITEM = 5;
const OPENED_TITLE = 'Priority issue 12';
const DETAIL_PATHS = ['/api/itembody', '/api/comments', '/api/issuetitle'];
const IMAGE_RENDER_BUDGET_MS = 3000;
const PREFETCH_BUDGET_MS = 15000;
const TEST_TIMEOUT_MS = 60000;

test.use({ ...devices['Pixel 7'], serviceWorkers: 'block' });

test('loads opened images while uncontrolled background details prefetch', async ({
  page,
}) => {
  test.setTimeout(TEST_TIMEOUT_MS);
  const harness = await startConsoleE2eHarness({
    openedItemPriorityLoad: {
      itemCount: ITEM_COUNT,
      commentDelayMs: 0,
      bodyDelayMs: 0,
      imagesPerItem: IMAGES_PER_ITEM,
      imageDelayMs: 100,
    },
  });
  try {
    const endpointsByItem = new Map<string, Set<string>>();
    const completedDetailItems = new Set<string>();
    page.on('response', (response) => {
      const responseUrl = new URL(response.url());
      const itemUrl = responseUrl.searchParams.get('url');
      const isDetailResponse =
        DETAIL_PATHS.includes(responseUrl.pathname) &&
        response.status() === 200 &&
        itemUrl !== null;
      if (!isDetailResponse) return;
      const endpoints = endpointsByItem.get(itemUrl) ?? new Set<string>();
      endpoints.add(responseUrl.pathname);
      endpointsByItem.set(itemUrl, endpoints);
      if (endpoints.size === DETAIL_PATHS.length) {
        completedDetailItems.add(itemUrl);
      }
    });
    const navigationStartedAt = Date.now();
    await page.goto(harness.appUrl);
    await expect(
      page.locator('.console-item-row'),
      'the harness must render all priority issue rows',
    ).toHaveCount(ITEM_COUNT);
    const openedRow = page
      .locator('.console-item-row', { hasText: OPENED_TITLE })
      .first();
    const openedImagesStart = Date.now();
    await openedRow.click();
    await expect(
      page
        .locator('.console-detail')
        .getByRole('button', { name: /^▸ Description$/ }),
    ).toBeVisible();
    await page
      .locator('.console-detail')
      .getByText('Description', { exact: true })
      .click();
    await expect
      .poll(
        async () =>
          Date.now() - openedImagesStart <= IMAGE_RENDER_BUDGET_MS
            ? page.evaluate((expectedImageCount) => {
                const images = Array.from(
                  document.querySelectorAll<HTMLImageElement>(
                    '.console-detail img',
                  ),
                );
                return (
                  images.length >= expectedImageCount &&
                  images.every(
                    (image) => image.complete && image.naturalWidth > 0,
                  )
                );
              }, IMAGES_PER_ITEM)
            : false,
        {
          timeout: IMAGE_RENDER_BUDGET_MS,
          message: `the opened item's ${IMAGES_PER_ITEM} images must render within ${IMAGE_RENDER_BUDGET_MS} ms of the row click`,
        },
      )
      .toBe(true);
    const prefetchRemainingMs = Math.max(
      1,
      PREFETCH_BUDGET_MS - (Date.now() - navigationStartedAt),
    );
    await expect
      .poll(
        () =>
          Date.now() - navigationStartedAt <= PREFETCH_BUDGET_MS
            ? completedDetailItems.size
            : 0,
        {
          timeout: prefetchRemainingMs,
          message: `background prefetch must complete all three detail responses for at least ${ITEM_COUNT} items; completed item count is ${completedDetailItems.size}`,
        },
      )
      .toBeGreaterThanOrEqual(ITEM_COUNT);
  } finally {
    await harness.stop();
  }
});
