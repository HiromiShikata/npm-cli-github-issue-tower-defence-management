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

const logRequestBodySize = async (
  request: Request,
  label: string,
): Promise<void> => {
  const { responseBodySize } = await request.sizes();
  console.log(`${label} response body size ${responseBodySize} bytes`);
};

type CommentsBodySizes = {
  opened: Promise<void> | undefined;
  other: Promise<void> | undefined;
  failedUrls: string[];
};

const watchCommentsBodySizes = (page: Page): CommentsBodySizes => {
  const sizes: CommentsBodySizes = {
    opened: undefined,
    other: undefined,
    failedUrls: [],
  };
  page.on('requestfinished', (request) => {
    const requestUrl = new URL(request.url());
    if (requestUrl.pathname !== '/api/comments') {
      return;
    }
    if (requestUrl.searchParams.get('url')?.endsWith('/issues/4039')) {
      if (sizes.opened === undefined) {
        sizes.opened = logRequestBodySize(request, 'opened item comments');
      }
      return;
    }
    if (sizes.other === undefined) {
      sizes.other = logRequestBodySize(request, 'other item comments');
    }
  });
  page.on('requestfailed', (request) => {
    if (new URL(request.url()).pathname !== '/api/comments') {
      return;
    }
    const reason = request.failure()?.errorText ?? 'unknown error';
    sizes.failedUrls.push(`${request.url()} (${reason})`);
  });
  return sizes;
};

const finishCommentsBodySizes = async (
  sizes: CommentsBodySizes,
): Promise<void> => {
  if (sizes.opened === undefined || sizes.other === undefined) {
    const missing = [
      sizes.opened === undefined ? 'opened item comments' : null,
      sizes.other === undefined ? 'other item comments' : null,
    ].filter((label) => label !== null);
    throw new Error(
      `no comments response body finished for ${missing.join(' and ')}; failed comments requests: ${sizes.failedUrls.join(', ') || 'none'}`,
    );
  }
  await Promise.all([sizes.opened, sizes.other]);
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
    stallCommentsBodyIssueNumber: 4001,
  });
  const commentsBodySizes = watchCommentsBodySizes(page);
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
    let resolveOtherCommentsHeaders: () => void = () => undefined;
    const otherCommentsHeaders = new Promise<void>((resolve) => {
      resolveOtherCommentsHeaders = resolve;
    });
    page.on('response', (response) => {
      const responseUrl = new URL(response.url());
      if (
        responseUrl.pathname === '/api/comments' &&
        !responseUrl.searchParams.get('url')?.endsWith('/issues/4039')
      ) {
        resolveOtherCommentsHeaders();
      }
    });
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

    await otherCommentsHeaders;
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
  } finally {
    try {
      await finishCommentsBodySizes(commentsBodySizes);
    } finally {
      await harness.stop();
    }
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
    stallCommentsBodyIssueNumber: 4001,
  });
  const commentsBodySizes = watchCommentsBodySizes(page);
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
    let resolveOtherCommentsHeaders: () => void = () => undefined;
    const otherCommentsHeaders = new Promise<void>((resolve) => {
      resolveOtherCommentsHeaders = resolve;
    });
    page.on('response', (response) => {
      const responseUrl = new URL(response.url());
      if (
        responseUrl.pathname === '/api/comments' &&
        !responseUrl.searchParams.get('url')?.endsWith('/issues/4039')
      ) {
        resolveOtherCommentsHeaders();
      }
    });
    await page.goto(harness.appUrl);
    const rows = page.locator('.console-item-row');
    await expect(rows).toHaveCount(76);
    const openedRow = rows.filter({ hasText: OPENED_ITEM_TITLE });
    await expect(openedRow).toContainText(OPENED_ITEM_TITLE);
    await expect
      .poll(() => inFlightComments.size, { timeout: 20_000, intervals: [20] })
      .toBeGreaterThan(0);

    await otherCommentsHeaders;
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
  } finally {
    try {
      await finishCommentsBodySizes(commentsBodySizes);
    } finally {
      await harness.stop();
    }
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
