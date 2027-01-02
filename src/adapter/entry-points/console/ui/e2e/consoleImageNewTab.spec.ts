import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { startConsoleE2eHarness } from './consoleTestHarness';

const IMAGE_URL = 'https://github.com/user-attachments/assets/new-tab-image';
const ITEM_TITLE =
  'Add inline review comments on the related pull request diff';

test('opens the original image in a new tab and uses the stored copy offline', async ({
  page,
  context,
}) => {
  const png = await sharp({
    create: {
      width: 96,
      height: 64,
      channels: 3,
      background: { r: 30, g: 120, b: 200 },
    },
  })
    .png()
    .toBuffer();
  const harness = await startConsoleE2eHarness({
    commentBody: `![screenshot](<${IMAGE_URL}>)`,
    imageFetcher: async () => ({
      status: 200,
      contentType: 'image/png',
      body: png,
    }),
  });
  try {
    await page.goto(harness.appUrl);
    await page
      .locator('.console-tab', { hasText: 'Failed Preparation' })
      .click();
    await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
    const image = page.locator('.console-comment img').first();
    await expect(image).toBeVisible();
    await expect
      .poll(() =>
        image.evaluate((element: HTMLImageElement) => element.naturalWidth),
      )
      .toBe(96);
    const onlineTab = context.waitForEvent('page');
    const onlineResponse = context.waitForEvent(
      'response',
      (response) =>
        response.url().includes('/api/img') &&
        response.request().isNavigationRequest(),
    );
    await image.click();
    const onlinePage = await onlineTab;
    await expect(onlinePage.locator('img')).toHaveAttribute(
      'src',
      /new-tab-image/,
    );
    const imageResponse = await onlineResponse;
    expect(imageResponse.headers()['content-type']).toBe('image/png');
    expect((await imageResponse.body()).length).toBe(png.length);
    await onlinePage.close();
    harness.cutNetwork();
    const offlineTab = context.waitForEvent('page');
    await image.click();
    const offlinePage = await offlineTab;
    await expect
      .poll(() =>
        offlinePage
          .locator('img')
          .evaluate((element: HTMLImageElement) => element.naturalWidth),
      )
      .toBe(96);
    await offlinePage.close();
  } finally {
    await harness.stop();
  }
});
