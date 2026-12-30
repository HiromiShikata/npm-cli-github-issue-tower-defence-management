import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const COMMENT_BODY = 'connection cut comment fixture';
const CONNECTION_RECOVERY_MAX_MS = 5_000;
const FAILURE_SETTLE_TIMEOUT_MS = 10_000;

type ObservedRequest = {
  path: string;
  at: number;
};

const openFixtureItem = async (
  page: Page,
  harness: ConsoleE2eHarness,
): Promise<void> => {
  await page.goto(harness.appRootUrl);
  await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
  await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
};

const recordRequests = (page: Page): ObservedRequest[] => {
  const requests: ObservedRequest[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (
      path === '/api/comment' ||
      path === '/api/triage' ||
      path === '/api/actionstatus'
    ) {
      requests.push({ path, at: Date.now() });
    }
  });
  return requests;
};

const statusRequestBetweenPosts = (
  requests: ObservedRequest[],
  path: string,
): void => {
  const posts = requests.filter((request) => request.path === path);
  expect(posts.length).toBeGreaterThanOrEqual(2);
  for (let index = 0; index < posts.length - 1; index += 1) {
    const firstPost = requests.indexOf(posts[index]);
    const nextPost = requests.indexOf(posts[index + 1]);
    const status = requests
      .slice(firstPost + 1, nextPost)
      .find((request) => request.path === '/api/actionstatus');
    expect(status).toBeDefined();
    expect((status?.at ?? 0) - posts[index].at).toBeLessThan(
      CONNECTION_RECOVERY_MAX_MS,
    );
    expect(
      posts[index + 1].at - (status?.at ?? posts[index + 1].at),
    ).toBeLessThan(CONNECTION_RECOVERY_MAX_MS);
  }
};

const routeUnknownActionStatus = async (page: Page): Promise<void> => {
  await page.route('**/api/actionstatus', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, state: 'unknown' }),
    }),
  );
};

const assertManualRetryAndNoFourthPost = async (
  page: Page,
  requests: ObservedRequest[],
  path: string,
): Promise<void> => {
  const failedBar = page.locator('.console-offline-bar[data-state="failed"]');
  await expect(failedBar).toBeVisible({ timeout: FAILURE_SETTLE_TIMEOUT_MS });
  await failedBar.locator('.console-offline-bar-summary').click();
  await expect(
    failedBar.getByRole('button', { name: /^Retry #/ }),
  ).toBeVisible();
  const postCount = requests.filter((request) => request.path === path).length;
  expect(postCount).toBe(3);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect
    .poll(() => requests.filter((request) => request.path === path).length, {
      timeout: CONNECTION_RECOVERY_MAX_MS,
    })
    .toBe(3);
};

test.describe('connection cut action resend', () => {
  test.use({ serviceWorkers: 'block' });

  test('cuts every comment submit, checks status before each resend, and stops at three with manual Retry', async ({
    page,
  }) => {
    const harness = await startConsoleE2eHarness();
    const requests = recordRequests(page);
    try {
      await routeUnknownActionStatus(page);
      await page.route('**/api/comment', (route) =>
        route.abort('connectionreset'),
      );
      await openFixtureItem(page, harness);
      await page.locator('.console-composer-input').fill(COMMENT_BODY);
      await page.getByRole('button', { name: 'Comment', exact: true }).click();

      await expect
        .poll(
          () =>
            requests.filter((request) => request.path === '/api/comment')
              .length,
          { timeout: CONNECTION_RECOVERY_MAX_MS },
        )
        .toBe(3);
      statusRequestBetweenPosts(requests, '/api/comment');
      await assertManualRetryAndNoFourthPost(page, requests, '/api/comment');
    } finally {
      await page.unrouteAll({ behavior: 'wait' });
      await harness.stop();
    }
  });

  test('cuts the first comment submit and delivers exactly once without a long wait', async ({
    page,
  }) => {
    const harness = await startConsoleE2eHarness();
    const requests = recordRequests(page);
    let commentPosts = 0;
    try {
      await routeUnknownActionStatus(page);
      await page.route('**/api/comment', async (route) => {
        commentPosts += 1;
        if (commentPosts === 1) {
          await route.abort('connectionreset');
          return;
        }
        await route.continue();
      });
      await openFixtureItem(page, harness);
      await page.locator('.console-composer-input').fill(COMMENT_BODY);
      await page.getByRole('button', { name: 'Comment', exact: true }).click();

      await expect
        .poll(
          () =>
            requests.filter((request) => request.path === '/api/comment')
              .length,
          { timeout: CONNECTION_RECOVERY_MAX_MS },
        )
        .toBe(2);
      statusRequestBetweenPosts(requests, '/api/comment');
      await expect
        .poll(
          () =>
            harness.commentCalls.filter((call) =>
              call.body.includes(COMMENT_BODY),
            ).length,
          { timeout: FAILURE_SETTLE_TIMEOUT_MS },
        )
        .toBe(1);
    } finally {
      await page.unrouteAll({ behavior: 'wait' });
      await harness.stop();
    }
  });

  test('cuts every close submit and stops at three with manual Retry', async ({
    page,
  }) => {
    const harness = await startConsoleE2eHarness();
    const requests = recordRequests(page);
    try {
      await routeUnknownActionStatus(page);
      await page.route('**/api/triage', (route) =>
        route.abort('connectionreset'),
      );
      await openFixtureItem(page, harness);
      await page.getByRole('button', { name: 'Close', exact: true }).click();

      await expect
        .poll(
          () =>
            requests.filter((request) => request.path === '/api/triage').length,
          { timeout: FAILURE_SETTLE_TIMEOUT_MS },
        )
        .toBeGreaterThanOrEqual(1);
      const firstTriagePostAt = requests.find(
        (request) => request.path === '/api/triage',
      )?.at;
      expect(firstTriagePostAt).toBeDefined();
      await expect
        .poll(
          () =>
            requests.filter((request) => request.path === '/api/triage').length,
          { timeout: CONNECTION_RECOVERY_MAX_MS },
        )
        .toBe(3);
      const triagePosts = requests.filter(
        (request) => request.path === '/api/triage',
      );
      expect(
        triagePosts[2].at - (firstTriagePostAt ?? triagePosts[0].at),
      ).toBeLessThan(CONNECTION_RECOVERY_MAX_MS);
      statusRequestBetweenPosts(requests, '/api/triage');
      await assertManualRetryAndNoFourthPost(page, requests, '/api/triage');
    } finally {
      await page.unrouteAll({ behavior: 'wait' });
      await harness.stop();
    }
  });
});
