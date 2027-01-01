import {
  devices,
  expect,
  type Page,
  type Request,
  test,
} from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const DETAIL_VISIBLE_BUDGET_MS = 2000;
const ROW_SUMMARY_BUDGET_MS = 7000;
const MOBILE_LATENCY_MS = 150;
const MOBILE_THROUGHPUT_BYTES_PER_SECOND = 187500;
const OPENED_ITEM_TITLE = 'Priority issue 40';
const OPENED_ITEM_COMMENT = 'Console E2E fixture comment 4039.';

const BOTH_COMMENTS_FINISHED = 'both comments responses finished';

const watchCommentsRequests = (page: Page) => {
  const finished = new Map<string, Request>();
  const pendingUrls = new Set<string>();
  const failures: string[] = [];
  const isComments = (request: Request): boolean =>
    new URL(request.url()).pathname === '/api/comments';
  page.on('request', (request) => {
    isComments(request) && pendingUrls.add(request.url());
  });
  page.on('requestfinished', (request) => {
    if (!isComments(request)) return;
    pendingUrls.delete(request.url());
    const label = new URL(request.url()).searchParams
      .get('url')
      ?.endsWith('/issues/4039')
      ? 'opened item comments'
      : 'other item comments';
    finished.has(label) || finished.set(label, request);
  });
  page.on('requestfailed', (request) => {
    if (!isComments(request)) return;
    pendingUrls.delete(request.url());
    failures.push(
      `${request.url()} (${request.failure()?.errorText ?? 'unknown error'})`,
    );
  });
  const describeState = (): string => {
    const missing = ['opened item comments', 'other item comments'].filter(
      (label) => !finished.has(label),
    );
    return missing.length === 0
      ? BOTH_COMMENTS_FINISHED
      : `no finished response for ${missing.join(' and ')}; pending: ${[...pendingUrls].join(', ') || 'none'}; failed: ${failures.join(', ') || 'none'}`;
  };
  return { finished, describeState };
};

const logCommentsBodySizes = async (
  comments: ReturnType<typeof watchCommentsRequests>,
): Promise<void> => {
  await expect
    .poll(comments.describeState, { timeout: 20_000 })
    .toBe(BOTH_COMMENTS_FINISHED);
  await Promise.all(
    [...comments.finished].map(async ([label, request]) => {
      const { responseBodySize } = await request.sizes();
      console.log(`${label} response body size ${responseBodySize} bytes`);
    }),
  );
};

test.use({ ...devices['Pixel 7'] });

test('shows the opened item description and comments before 76 background summaries finish', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const harness = await startConsoleE2eHarness({
    openedItemPriorityLoad: {
      itemCount: 76,
      commentsPerItem: 20,
      slowCommentsIssueNumber: 4039,
      slowCommentsDelayMs: 900,
      slowCommentsCount: 75,
      commentDelayMs: 300,
      bodyDelayMs: 300,
      imagesPerItem: 3,
      imageDelayMs: 100,
    },
  });
  const comments = watchCommentsRequests(page);
  try {
    const inFlightComments = new Set<string>();
    page.on('request', (request) => {
      new URL(request.url()).pathname === '/api/comments' &&
        inFlightComments.add(request.url());
    });
    const forgetComment = (request: { url: () => string }): void => {
      inFlightComments.delete(request.url());
    };
    page.on('requestfinished', forgetComment);
    page.on('requestfailed', forgetComment);
    const cdpSession = await page.context().newCDPSession(page);
    await cdpSession.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: MOBILE_LATENCY_MS,
      downloadThroughput: MOBILE_THROUGHPUT_BYTES_PER_SECOND,
      uploadThroughput: MOBILE_THROUGHPUT_BYTES_PER_SECOND,
    });
    await page.goto(harness.appUrl, { waitUntil: 'commit' });
    const rows = page.locator('.console-item-row');
    await expect(rows).toHaveCount(76);
    const openedRow = rows.filter({ hasText: OPENED_ITEM_TITLE });
    await expect(openedRow).toContainText(OPENED_ITEM_TITLE);
    await expect
      .poll(() => inFlightComments.size, { timeout: 20_000, intervals: [20] })
      .toBeGreaterThan(0);

    const openedAt = Date.now();
    await openedRow.click();
    const detail = page.locator('.console-detail');
    const commentsVisible = await expect
      .poll(() => detail.getByText(OPENED_ITEM_COMMENT).first().isVisible(), {
        timeout: DETAIL_VISIBLE_BUDGET_MS,
        intervals: [20],
      })
      .toBe(true)
      .then(() => true)
      .catch((error) => {
        console.log(error);
        return false;
      });
    const commentsVisibleMs = Date.now() - openedAt;
    console.log(`opened item comments visible after ${commentsVisibleMs} ms`);
    expect(commentsVisible).toBe(true);
    expect(commentsVisibleMs).toBeLessThan(DETAIL_VISIBLE_BUDGET_MS);

    const descriptionToggle = detail.locator('.console-panel-toggle', {
      hasText: 'Description',
    });
    const descriptionIsCollapsed =
      (await descriptionToggle.getAttribute('aria-expanded')) !== 'true';
    await (descriptionIsCollapsed
      ? descriptionToggle.click()
      : Promise.resolve());
    const descriptionVisible = await expect
      .poll(
        () =>
          detail
            .getByText('Description line 1 of the fixture body.')
            .isVisible(),
        { timeout: DETAIL_VISIBLE_BUDGET_MS, intervals: [20] },
      )
      .toBe(true)
      .then(() => true)
      .catch((error) => {
        console.log(error);
        return false;
      });
    const descriptionVisibleMs = Date.now() - openedAt;
    console.log(
      `opened item description visible after ${descriptionVisibleMs} ms`,
    );
    expect(descriptionVisible).toBe(true);
    expect(descriptionVisibleMs).toBeLessThan(DETAIL_VISIBLE_BUDGET_MS);

    await page.goBack();
    await expect(rows).toHaveCount(76);
    await expect
      .poll(
        () =>
          page
            .locator('.console-list .console-item-executive-summary')
            .filter({ hasText: /Console E2E fixture comment/ })
            .count(),
        {
          timeout: 120_000,
          intervals: [100],
        },
      )
      .toBe(76);
    await logCommentsBodySizes(comments);
  } finally {
    await harness.stop();
  }
});

test('shows the opened item description and comments within the detail budget without throttling', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const harness = await startConsoleE2eHarness({
    openedItemPriorityLoad: {
      itemCount: 76,
      commentsPerItem: 20,
      slowCommentsIssueNumber: 4039,
      slowCommentsDelayMs: 900,
      slowCommentsCount: 75,
      commentDelayMs: 300,
      bodyDelayMs: 300,
      imagesPerItem: 3,
      imageDelayMs: 100,
    },
  });
  const comments = watchCommentsRequests(page);
  try {
    const inFlightComments = new Set<string>();
    page.on('request', (request) => {
      new URL(request.url()).pathname === '/api/comments' &&
        inFlightComments.add(request.url());
    });
    const forgetComment = (request: { url: () => string }): void => {
      inFlightComments.delete(request.url());
    };
    page.on('requestfinished', forgetComment);
    page.on('requestfailed', forgetComment);
    await page.goto(harness.appUrl);
    const rows = page.locator('.console-item-row');
    await expect(rows).toHaveCount(76);
    const openedRow = rows.filter({ hasText: OPENED_ITEM_TITLE });
    await expect(openedRow).toContainText(OPENED_ITEM_TITLE);
    await expect
      .poll(() => inFlightComments.size, { timeout: 20_000, intervals: [20] })
      .toBeGreaterThan(0);

    const openedAt = Date.now();
    await openedRow.click();
    const detail = page.locator('.console-detail');
    const commentsVisible = await expect
      .poll(() => detail.getByText(OPENED_ITEM_COMMENT).first().isVisible(), {
        timeout: DETAIL_VISIBLE_BUDGET_MS,
        intervals: [20],
      })
      .toBe(true)
      .then(() => true)
      .catch(() => false);
    const commentsVisibleMs = Date.now() - openedAt;
    console.log(`opened item comments visible after ${commentsVisibleMs} ms`);
    expect(commentsVisible).toBe(true);
    expect(commentsVisibleMs).toBeLessThan(DETAIL_VISIBLE_BUDGET_MS);

    const descriptionToggle = detail.locator('.console-panel-toggle', {
      hasText: 'Description',
    });
    const descriptionIsCollapsed =
      (await descriptionToggle.getAttribute('aria-expanded')) !== 'true';
    await (descriptionIsCollapsed
      ? descriptionToggle.click()
      : Promise.resolve());
    const descriptionVisible = await expect
      .poll(
        () =>
          detail
            .getByText('Description line 1 of the fixture body.')
            .isVisible(),
        { timeout: DETAIL_VISIBLE_BUDGET_MS, intervals: [20] },
      )
      .toBe(true)
      .then(() => true)
      .catch(() => false);
    const descriptionVisibleMs = Date.now() - openedAt;
    console.log(
      `opened item description visible after ${descriptionVisibleMs} ms`,
    );
    expect(descriptionVisible).toBe(true);
    expect(descriptionVisibleMs).toBeLessThan(DETAIL_VISIBLE_BUDGET_MS);
    await logCommentsBodySizes(comments);
  } finally {
    await harness.stop();
  }
});

test('shows all row summaries within the row summary budget without opening an item', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const harness = await startConsoleE2eHarness({
    openedItemPriorityLoad: {
      itemCount: 76,
      commentDelayMs: 300,
      bodyDelayMs: 300,
      imagesPerItem: 3,
      imageDelayMs: 100,
    },
  });
  try {
    const cdpSession = await page.context().newCDPSession(page);
    await cdpSession.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: MOBILE_LATENCY_MS,
      downloadThroughput: MOBILE_THROUGHPUT_BYTES_PER_SECOND,
      uploadThroughput: MOBILE_THROUGHPUT_BYTES_PER_SECOND,
    });
    const startedAt = Date.now();
    await page.goto(harness.appUrl);
    await expect(
      page.locator('.console-list .console-item-executive-summary'),
    ).toHaveCount(76, { timeout: ROW_SUMMARY_BUDGET_MS });
    const summaries = page
      .locator('.console-list .console-item-executive-summary')
      .filter({ hasText: /Console E2E fixture comment/ });
    await expect(summaries).toHaveCount(76, { timeout: 100 });
    const elapsedMs = Date.now() - startedAt;
    console.log(`row summaries visible after ${elapsedMs} ms`);
    expect(elapsedMs).toBeLessThan(ROW_SUMMARY_BUDGET_MS);
  } finally {
    await harness.stop();
  }
});
