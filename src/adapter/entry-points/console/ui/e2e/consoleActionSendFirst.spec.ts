import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE = 'Priority issue 40';
const NEXT_ITEM_TITLE = 'Priority issue 41';
const ACTION_BODY = 'send-first acceptance comment';
const UNDO_WINDOW_SECONDS = 5;
const PRIORITY_VIDEO_URL =
  'https://github.com/user-attachments/assets/priority-video';

const showDescription = async (
  page: import('@playwright/test').Page,
  expectedItemTitle: string,
): Promise<void> => {
  await expect(page.locator('.console-detail-title-text')).toContainText(
    expectedItemTitle,
  );
  const commentList = page.locator('.console-comment-list');
  await expect(commentList).toBeVisible();
  await expect(commentList.locator('.console-comment-loading')).toHaveCount(0);
  await expect(commentList.locator('.console-comment')).toHaveCount(1);
  const toggle = page.locator('.console-detail .console-panel-toggle', {
    hasText: 'Description',
  });
  await expect(toggle).toBeVisible();
  const isCollapsed = (await toggle.getAttribute('aria-expanded')) !== 'true';
  await (isCollapsed ? toggle.click() : Promise.resolve());
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
};

const openPriorityItem = async (
  page: import('@playwright/test').Page,
  harness: ConsoleE2eHarness,
): Promise<void> => {
  await page.goto(harness.appUrl);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
};

test('sends an action before slow media and keeps it hidden across reopen', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    mediaResponse: {
      body: fs.readFileSync(
        path.join(__dirname, 'fixtures', 'csp-sample.webm'),
      ),
      contentType: 'video/webm',
    },
    mediaResponseDelayMs: 9_000,
    mediaTcpProxy: { bytesPerSecond: 16_000 },
    commentBody: PRIORITY_VIDEO_URL,
    openedItemPriorityLoad: {
      itemCount: 76,
      commentDelayMs: 100,
      bodyDelayMs: 100,
      imagesPerItem: 8,
      videosPerItem: 1,
      imageDelayMs: 9_000,
      imageBytes: 200 * 1024,
    },
  });
  try {
    await page.route('**/api/attachment-kind**', async (route) => {
      const url = new URL(route.request().url());
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          kind:
            url.searchParams.get('url') === PRIORITY_VIDEO_URL
              ? 'video'
              : 'image',
        }),
      });
    });
    const sentAtByRequest = new Map<string, number>();
    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        /\/api\/(comment|triage)\b/.test(request.url())
      ) {
        sentAtByRequest.set(request.url(), Date.now());
      }
    });
    await openPriorityItem(page, harness);
    await showDescription(page, ITEM_TITLE);
    await expect(page.locator('.console-detail img')).toHaveCount(8);
    await expect
      .poll(() => harness.loadStats().githubPeakInFlightImageFetches, {
        timeout: 20_000,
      })
      .toBeGreaterThan(0);

    await page.locator('.console-composer-input').fill(ACTION_BODY);
    await page
      .getByRole('button', { name: 'Comment & Awaiting Workspace' })
      .click();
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
      (Date.now() - pressedAt) / 1000 - UNDO_WINDOW_SECONDS;
    console.log(`SEND_TO_RECEIPT_SECONDS=${receiptSeconds.toFixed(3)}`);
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

    harness.liftSlowLink();
    harness.setMediaResponseDelayMs(0);
    await showDescription(page, NEXT_ITEM_TITLE);
    await expect(page.locator('.console-detail img')).toHaveCount(8);
    await expect(page.locator('.console-detail video')).toHaveCount(1);
    await expect
      .poll(
        () =>
          page
            .locator('.console-detail img')
            .evaluateAll((images) =>
              images.every(
                (image) => (image as HTMLImageElement).naturalWidth > 0,
              ),
            ),
        { timeout: 90_000 },
      )
      .toBe(true);
    await expect
      .poll(
        () =>
          page
            .locator('.console-detail video')
            .evaluate((element) => (element as HTMLVideoElement).readyState),
        { timeout: 60_000 },
      )
      .toBeGreaterThan(0);

    await page.goto(harness.appUrl);
    await expect(
      page.locator('.console-item-row', { hasText: ITEM_TITLE }),
    ).toHaveCount(0);
    await expect(
      page.locator('.console-tab', { hasText: 'Awaiting Owner' }),
    ).toContainText('75');
    await page.screenshot({ path: 'test-results/send-first-reopened.png' });

    expect(sentAtByRequest.size).toBeGreaterThan(0);
  } finally {
    await harness.stop();
  }
});

test('resends a held direct send within five seconds after its undo window while eight slow images load', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    mediaResponse: {
      body: fs.readFileSync(
        path.join(__dirname, 'fixtures', 'csp-sample.webm'),
      ),
      contentType: 'video/webm',
    },
    mediaResponseDelayMs: 9_000,
    mediaTcpProxy: { bytesPerSecond: 16_000 },
    commentBody: PRIORITY_VIDEO_URL,
    openedItemPriorityLoad: {
      itemCount: 76,
      commentDelayMs: 100,
      bodyDelayMs: 100,
      imagesPerItem: 8,
      videosPerItem: 1,
      imageDelayMs: 9_000,
      imageBytes: 200 * 1024,
    },
  });
  try {
    await page.route('**/api/attachment-kind**', async (route) => {
      const url = new URL(route.request().url());
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          kind:
            url.searchParams.get('url') === PRIORITY_VIDEO_URL
              ? 'video'
              : 'image',
        }),
      });
    });
    const requests: Array<{ actionId: string; receivedAt: number }> = [];
    await page.route(/\/api\/(comment|triage)\b/, async (route) => {
      await (route.request().method() === 'POST'
        ? (async () => {
            const body = route.request().postDataJSON() as { actionId: string };
            const requestNumber = requests.length;
            requests.push({ actionId: body.actionId, receivedAt: Date.now() });
            await (requestNumber === 0
              ? new Promise<void>(() => {})
              : route.continue());
          })()
        : route.continue());
    });
    await openPriorityItem(page, harness);
    await showDescription(page, ITEM_TITLE);
    await expect(page.locator('.console-detail img')).toHaveCount(8);
    await expect
      .poll(() => harness.loadStats().githubPeakInFlightImageFetches, {
        timeout: 20_000,
      })
      .toBeGreaterThan(0);

    await page.locator('.console-composer-input').fill(ACTION_BODY);
    const pressedAt = Date.now();
    await page
      .getByRole('button', { name: 'Comment & Awaiting Workspace' })
      .click();
    await page.waitForTimeout(UNDO_WINDOW_SECONDS * 1_000);
    await expect.poll(() => requests.length, { timeout: 5_000 }).toBe(1);
    const actionId = requests[0].actionId;
    const firstSentAt = requests[0].receivedAt;
    await expect
      .poll(() => requests.length, { timeout: 5_000 })
      .toBeGreaterThanOrEqual(2);
    const receiptSeconds =
      (requests[1].receivedAt - pressedAt) / 1_000 - UNDO_WINDOW_SECONDS;
    const firstToSecondSeconds = (requests[1].receivedAt - firstSentAt) / 1_000;
    console.log(`SEND_TO_RECEIPT_SECONDS=${receiptSeconds.toFixed(3)}`);
    console.log(`FIRST_TO_SECOND_SECONDS=${firstToSecondSeconds.toFixed(3)}`);
    expect(requests[1].actionId).toBe(actionId);
    expect(firstSentAt - pressedAt).toBeGreaterThanOrEqual(
      UNDO_WINDOW_SECONDS * 1_000,
    );
    expect(firstToSecondSeconds).toBeLessThan(5);
    expect(receiptSeconds).toBeLessThan(5);
    await expect
      .poll(
        () =>
          harness.commentCalls.filter((call) => call.body.includes(ACTION_BODY))
            .length,
      )
      .toBe(1);
  } finally {
    await harness.stop();
  }
});

test('sends an action before eight slow videos', async ({ page }) => {
  const harness = await startConsoleE2eHarness({
    mediaResponse: {
      body: fs.readFileSync(
        path.join(__dirname, 'fixtures', 'csp-sample.webm'),
      ),
      contentType: 'video/webm',
    },
    mediaResponseDelayMs: 9_000,
    mediaTcpProxy: { bytesPerSecond: 16_000 },
    commentBody: `https://github.com/user-attachments/assets/priority-video-1

https://github.com/user-attachments/assets/priority-video-2

https://github.com/user-attachments/assets/priority-video-3

https://github.com/user-attachments/assets/priority-video-4

https://github.com/user-attachments/assets/priority-video-5

https://github.com/user-attachments/assets/priority-video-6

https://github.com/user-attachments/assets/priority-video-7

https://github.com/user-attachments/assets/priority-video-8`,
    openedItemPriorityLoad: {
      itemCount: 76,
      commentDelayMs: 100,
      bodyDelayMs: 100,
      imagesPerItem: 0,
      imageDelayMs: 9_000,
      imageBytes: 200 * 1024,
    },
  });
  try {
    await page.route('**/api/attachment-kind**', async (route) => {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ kind: 'video' }),
      });
    });
    await openPriorityItem(page, harness);
    await showDescription(page, ITEM_TITLE);
    await expect(page.locator('.console-detail video')).toHaveCount(8);

    await page.locator('.console-composer-input').fill(ACTION_BODY);
    await page
      .getByRole('button', { name: 'Comment & Awaiting Workspace' })
      .click();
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
      (Date.now() - pressedAt) / 1000 - UNDO_WINDOW_SECONDS;
    console.log(
      `SEND_TO_RECEIPT_SECONDS_8_VIDEOS=${receiptSeconds.toFixed(3)}`,
    );
    console.log(
      `MEDIA_REQUESTS_AT_PRESS_8_VIDEOS=${harness.loadStats().consoleProxyMediaRequestsAtLastCommentPost}`,
    );
    expect(
      harness.commentCalls.some((call) => call.body.includes(ACTION_BODY)),
    ).toBe(true);
    expect(receiptSeconds).toBeLessThan(5);
    expect(
      harness.loadStats().consoleProxyMediaRequestsAtLastCommentPost,
    ).toBeGreaterThan(0);
  } finally {
    await harness.stop();
  }
});

test('keeps a pressed action hidden after reopening the page while its first send is still held', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    openedItemPriorityLoad: {
      itemCount: 76,
      commentDelayMs: 100,
      bodyDelayMs: 100,
      imagesPerItem: 1,
    },
  });
  try {
    const requests: Array<{ actionId: string; receivedAt: number }> = [];
    let releaseSecondSend: () => void = () => undefined;
    const secondSendReleased = new Promise<void>((resolve) => {
      releaseSecondSend = resolve;
    });
    await page.route(/\/api\/(comment|triage)\b/, async (route) => {
      await (route.request().method() === 'POST'
        ? (async () => {
            const body = route.request().postDataJSON() as { actionId: string };
            const requestNumber = requests.length;
            requests.push({ actionId: body.actionId, receivedAt: Date.now() });
            await (requestNumber === 0
              ? new Promise<void>(() => {})
              : secondSendReleased.then(() => route.continue()));
          })()
        : route.continue());
    });
    await openPriorityItem(page, harness);
    await page.locator('.console-composer-input').fill(ACTION_BODY);
    await page
      .getByRole('button', { name: 'Comment & Awaiting Workspace' })
      .click();
    await page.waitForTimeout(UNDO_WINDOW_SECONDS * 1_000);
    await expect.poll(() => requests.length, { timeout: 5_000 }).toBe(1);
    await expect
      .poll(() => requests.length, { timeout: 5_000 })
      .toBeGreaterThanOrEqual(2);

    await page.goto(harness.appUrl);
    await page.waitForFunction(
      () => navigator.serviceWorker.controller !== null,
    );
    await expect(
      page.locator('.console-item-row', { hasText: NEXT_ITEM_TITLE }),
    ).toBeVisible();
    await expect(
      page.locator('.console-item-row', { hasText: ITEM_TITLE }),
    ).toHaveCount(0);
    releaseSecondSend();
    await expect
      .poll(
        () =>
          harness.commentCalls.filter((call) => call.body.includes(ACTION_BODY))
            .length,
      )
      .toBe(1);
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
    await page
      .getByRole('button', { name: 'Comment & Awaiting Workspace' })
      .click();
    await expect(
      page.locator('.console-tab', { hasText: 'Awaiting Owner' }),
    ).toContainText('75');
    const snapshotPath = path.join(
      harness.consoleDataOutputDir,
      'acme',
      'prs',
      'list.json',
    );
    const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8')) as {
      generatedAt: string;
    };
    snapshot.generatedAt = new Date(Date.now() + 1_000).toISOString();
    fs.writeFileSync(snapshotPath, JSON.stringify(snapshot));

    await page.reload();
    await page.screenshot({ path: 'test-results/send-first-reopened.png' });
    await expect(
      page.locator('.console-item-row', { hasText: ITEM_TITLE }),
    ).toHaveCount(0);
    await expect(
      page.locator('.console-tab', { hasText: 'Awaiting Owner' }),
    ).toContainText('75');

    await page.waitForTimeout(2_000);
    harness.releaseHeldCommentPosts();
    await expect
      .poll(
        () =>
          harness.commentCalls.filter((call) => call.body.includes(ACTION_BODY))
            .length,
      )
      .toBe(1);
    await page.reload();
    await expect(
      page.locator('.console-item-row', { hasText: ITEM_TITLE }),
    ).toHaveCount(0);
  } finally {
    harness.releaseHeldCommentPosts();
    await harness.stop();
  }
});
