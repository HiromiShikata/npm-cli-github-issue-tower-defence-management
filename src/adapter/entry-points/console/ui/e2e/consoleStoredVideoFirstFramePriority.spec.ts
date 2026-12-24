import * as fs from 'node:fs';
import * as path from 'node:path';
import { devices, expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

test.use({ ...devices['Pixel 5'], hasTouch: true, isMobile: true });

const VIDEO_URL = 'https://github.com/user-attachments/assets/stored-video-first-frame';
const FRAME_DISPLAY_BUDGET_MS = 200;
const fixture = path.join(__dirname, 'fixtures', 'csp-sample.webm');

test('displays the first frame of a stored video within 200 ms from detail reveal without cached metadata', async ({
  page,
}) => {
  const fixtureBytes = fs.readFileSync(fixture);
  const harness = await startConsoleE2eHarness({
    itemBody: VIDEO_URL,
    commentBody: VIDEO_URL,
    mediaResponse: {
      body: Buffer.concat(Array.from({ length: 512 }, () => fixtureBytes)),
      contentType: 'video/webm',
    },
    openedItemPriorityLoad: {
      itemCount: 0,
      backgroundTabItemCount: 0,
      commentDelayMs: 3000,
      bodyDelayMs: 3000,
      imagesPerItem: 0,
      imageDelayMs: 0,
    },
  });
  try {
    await page.route('**/api/attachment-kind**', async (route) => {
      await page.waitForTimeout(3000);
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ kind: 'video' }),
      });
    });
    await page.goto(harness.appRootUrl);
    const row = page.locator('.console-item-row').first();
    await expect(row).toBeVisible();
    await row.click();
    const description = page.locator('.console-panel-toggle', {
      hasText: 'Description',
    });
    const startedAt = Date.now();
    await description.click();
    let firstFrameAt: number | null = null;
    const deadline = startedAt + 10_000;
    while (Date.now() < deadline && firstFrameAt === null) {
      const readyState = await page.evaluate(() => {
        const video = document.querySelector<HTMLVideoElement>(
          '.console-detail-body > .console-panel:first-of-type video',
        );
        return video?.readyState ?? 0;
      });
      if (readyState >= 2) firstFrameAt = Date.now();
      else await page.waitForTimeout(20);
    }
    const elapsedMs = (firstFrameAt ?? Date.now()) - startedAt;
    console.log(`stored-video-first-frame-ms: ${elapsedMs}`);
    expect(elapsedMs).toBeLessThanOrEqual(FRAME_DISPLAY_BUDGET_MS);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await harness.stop();
  }
});
