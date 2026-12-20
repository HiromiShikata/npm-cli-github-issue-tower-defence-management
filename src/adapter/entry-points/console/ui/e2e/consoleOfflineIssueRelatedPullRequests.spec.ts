import { expect, type Page, test } from '@playwright/test';
import {
  CONSOLE_E2E_INLINE_COMMENT_PR_URL,
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ISSUE_ROW_TEXT =
  'Add inline review comments on the related pull request diff';
const RELATED_PULL_REQUEST_BRANCH = 'feature/911-related-pr-inline-comments';

const waitForServiceWorkerControl = (page: Page) =>
  page.waitForFunction(
    async () => {
      const registration = await navigator.serviceWorker.ready;
      return (
        registration.active !== null &&
        navigator.serviceWorker.controller !== null
      );
    },
    { timeout: 10_000 },
  );

const storedApiPaths = (page: Page, resourceUrl: string): Promise<string[]> =>
  page.evaluate(async (url) => {
    const cache = await caches.open('console-api-v1');
    const requests = await cache.keys();
    return requests
      .map((request) => new URL(request.url))
      .filter((requestUrl) => requestUrl.searchParams.get('url') === url)
      .map((requestUrl) => requestUrl.pathname);
  }, resourceUrl);

test('opening an issue with a related open pull request offline shows the related pull request from the local copy and no load error', async ({
  page,
}, testInfo) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appRootUrl);
    await waitForServiceWorkerControl(page);
    await expect
      .poll(() => storedApiPaths(page, CONSOLE_E2E_INLINE_COMMENT_PR_URL), {
        timeout: 15_000,
      })
      .toEqual(expect.arrayContaining(['/api/prfiles', '/api/prcommits']));

    await page.context().setOffline(true);
    await page.goto(harness.appRootUrl);
    await page
      .locator('.console-tab', { hasText: 'Failed Preparation' })
      .click();
    const row = page.locator('.console-item-row', { hasText: ISSUE_ROW_TEXT });
    await expect(row).toBeVisible();
    await row.click();

    await expect(page.getByText(RELATED_PULL_REQUEST_BRANCH)).toBeVisible();
    await expect(
      page.getByText('Failed to load related pull requests'),
    ).toHaveCount(0);
    await page.screenshot({
      path:
        process.env.CONSOLE_E2E_SCREENSHOT_PATH ??
        testInfo.outputPath('offline-issue.png'),
    });
  } finally {
    await page.context().setOffline(false);
    await harness.stop();
  }
});
