import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE = 'Priority issue 40';
const ACTION_BODY = 'send-first acceptance comment';

const openPriorityItem = async (
  page: import('@playwright/test').Page,
  harness: ConsoleE2eHarness,
): Promise<void> => {
  await page.goto(harness.appRootUrl);
  await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
  await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
};

test('sends an action before slow media and keeps it hidden across reopen', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const harness = await startConsoleE2eHarness({
    mediaResponseDelayMs: 9_000,
    mediaTcpProxy: { bytesPerSecond: 16_000 },
    commentBody:
      'https://github.com/user-attachments/assets/priority-video.mp4',
    openedItemPriorityLoad: {
      itemCount: 76,
      commentDelayMs: 100,
      bodyDelayMs: 100,
      imagesPerItem: 8,
      imageDelayMs: 9_000,
      imageBytes: 200 * 1024,
    },
  });
  try {
    const sentAtByRequest = new Map<string, number>();
    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        request.url().endsWith('/api/comment')
      ) {
        sentAtByRequest.set(request.url(), Date.now());
      }
    });
    await openPriorityItem(page, harness);
    await expect
      .poll(() => harness.loadStats().githubPeakInFlightImageFetches, {
        timeout: 20_000,
      })
      .toBeGreaterThan(0);

    await page.locator('.console-composer-input').fill(ACTION_BODY);
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    const pressedAt = Date.now();

    const deadline = Date.now() + 60_000;
    while (
      harness.commentCalls.filter((call) => call.body.includes(ACTION_BODY))
        .length === 0 &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const receiptSeconds =
      (Date.now() - (sentAtByRequest.values().next().value ?? pressedAt)) /
      1000;
    console.log(`SEND_TO_RECEIPT_SECONDS=${Math.max(0, receiptSeconds)}`);
    console.log(
      `CONNECTIONS_AT_PRESS=${harness.loadStats().consoleProxyConnectionsAtLastCommentPost}`,
    );
    expect(
      harness.commentCalls.some((call) => call.body.includes(ACTION_BODY)),
    ).toBe(true);
    expect(receiptSeconds).toBeLessThan(5);
    expect(harness.loadStats().githubPeakInFlightImageFetches).toBeGreaterThan(
      0,
    );
    expect(
      harness.loadStats().consoleProxyMediaRequestsAtLastCommentPost,
    ).toBeGreaterThan(0);

    await expect(page.locator('.console-detail img')).toHaveCount(8);
    await expect(page.locator('.console-detail video')).toHaveCount(1);
    await expect
      .poll(() =>
        page
          .locator('.console-detail img')
          .evaluateAll((images) =>
            images.every(
              (image) => (image as HTMLImageElement).naturalWidth > 0,
            ),
          ),
      )
      .toBe(true);
    const video = page.locator('.console-detail video');
    if (
      await video.evaluate(
        (element) => (element as HTMLVideoElement).readyState > 0,
      )
    ) {
      await expect(video).toHaveJSProperty('readyState', expect.any(Number));
    } else {
      await expect(video).toBeVisible();
    }

    await page.goto(harness.appUrl);
    await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
    await expect(
      page.locator('.console-item-row', { hasText: ITEM_TITLE }),
    ).toHaveCount(0);
    await expect(
      page.locator('.console-tab', { hasText: 'Workflow Blocker' }),
    ).toContainText('75');
    await page.screenshot({ path: 'test-results/send-first-reopened.png' });

    expect(sentAtByRequest.size).toBeGreaterThan(0);
  } finally {
    await harness.stop();
  }
});

test('keeps a held action hidden when a post-press snapshot still contains the item', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    mediaTcpProxy: { bytesPerSecond: 16_000 },
    holdCommentPosts: true,
    openedItemPriorityLoad: {
      itemCount: 76,
      commentDelayMs: 100,
      bodyDelayMs: 100,
      imagesPerItem: 1,
    },
  });
  try {
    await openPriorityItem(page, harness);
    await page.locator('.console-composer-input').fill(ACTION_BODY);
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    const snapshotPath = path.join(
      harness.consoleDataOutputDir,
      'acme',
      'workflow-blocker',
      'list.json',
    );
    const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8')) as {
      generatedAt: string;
    };
    snapshot.generatedAt = new Date(Date.now() + 1_000).toISOString();
    fs.writeFileSync(snapshotPath, JSON.stringify(snapshot));

    await page.reload();
    await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
    await page.screenshot({ path: 'test-results/send-first-reopened.png' });
    await expect(
      page.locator('.console-item-row', { hasText: ITEM_TITLE }),
    ).toHaveCount(0);
    await expect(
      page.locator('.console-tab', { hasText: 'Workflow Blocker' }),
    ).toContainText('75');

    harness.releaseHeldCommentPosts();
    await expect
      .poll(
        () =>
          harness.commentCalls.filter((call) => call.body.includes(ACTION_BODY))
            .length,
      )
      .toBe(1);
    await page.reload();
    await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
    await expect(
      page.locator('.console-item-row', { hasText: ITEM_TITLE }),
    ).toHaveCount(0);
  } finally {
    harness.releaseHeldCommentPosts();
    await harness.stop();
  }
});
