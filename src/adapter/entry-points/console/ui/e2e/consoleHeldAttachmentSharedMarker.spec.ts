import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const HELD_FILE_NAME = 'held-shot.png';
const COMMENT_TEXT = 'comment written while offline';
const TRANSITION_TIMEOUT_MS = 3_000;
const MISSING_FILES_NOTICE = /no longer stored in this browser/;
const HELD_MARKER = /held-attachment:/;
const UPLOADED_IMAGE_MARKDOWN = /!\[held-shot\.png\]\(https:\/\/github\.com\/user-attachments\/assets\/[^)]+\)/;

const waitForServiceWorkerControl = (page: Page) =>
  page.waitForFunction(async () => {
    const registration = await navigator.serviceWorker.ready;
    return (
      registration.active !== null &&
      navigator.serviceWorker.controller !== null
    );
  });

const goToItemAndOpenComposer = async (
  page: Page,
  harness: ConsoleE2eHarness,
): Promise<void> => {
  await page.goto(harness.appRootUrl, { timeout: 30_000 });
  await waitForServiceWorkerControl(page);
  await page
    .locator('.console-tab', { hasText: 'Workflow Blocker' })
    .click({ timeout: TRANSITION_TIMEOUT_MS });
  await page
    .locator('.console-item-row', { hasText: ITEM_TITLE })
    .click({ timeout: TRANSITION_TIMEOUT_MS });
  const composer = page.locator('.console-composer-input');
  if ((await composer.count()) === 0) {
    await page.locator('.console-composer-toggle').click();
  }
  await expect(composer).toBeVisible({ timeout: TRANSITION_TIMEOUT_MS });
};

const goOffline = async (
  context: BrowserContext,
  harness: ConsoleE2eHarness,
): Promise<void> => {
  await context.setOffline(true);
  harness.cutNetwork();
};

const goOnline = async (
  page: Page,
  context: BrowserContext,
  harness: ConsoleE2eHarness,
): Promise<void> => {
  harness.restoreNetwork();
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
};

const clickComment = (page: Page): Promise<void> =>
  page
    .getByRole('button', { name: 'Comment', exact: true })
    .click({ timeout: TRANSITION_TIMEOUT_MS });

test.describe('held attachment shared by queued comments is kept until a comment delivers', () => {
  let harness: ConsoleE2eHarness;

  test.beforeEach(async () => {
    harness = await startConsoleE2eHarness();
  });

  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'wait' });
    harness.restoreNetwork();
    await harness.stop();
  });

  test('a failed send keeps the held image in the restored draft, a second send delivers it once, and no missing-files notice appears', async ({
    page,
    context,
  }) => {
    await goToItemAndOpenComposer(page, harness);
    const composer = page.locator('.console-composer-input');

    await composer.fill(COMMENT_TEXT);
    await goOffline(context, harness);
    await page.getByLabel('Attach files').setInputFiles({
      name: HELD_FILE_NAME,
      mimeType: 'image/png',
      buffer: Buffer.from('held image bytes'),
    });
    await expect
      .poll(() => composer.inputValue(), { timeout: TRANSITION_TIMEOUT_MS })
      .toMatch(HELD_MARKER);

    await clickComment(page);
    await expect
      .poll(() => composer.inputValue(), { timeout: TRANSITION_TIMEOUT_MS })
      .toMatch(HELD_MARKER);

    await expect(page.locator('.console-offline-bar-row')).toHaveCount(1, {
      timeout: TRANSITION_TIMEOUT_MS,
    });
    await expect(
      page.getByRole('button', { name: 'Comment', exact: true }),
    ).toBeEnabled({ timeout: TRANSITION_TIMEOUT_MS });
    await clickComment(page);
    await expect(page.locator('.console-offline-bar-row')).toHaveCount(2, {
      timeout: TRANSITION_TIMEOUT_MS,
    });

    await page
      .locator('.console-offline-bar-row')
      .first()
      .getByRole('button', { name: /^Discard / })
      .click({ timeout: TRANSITION_TIMEOUT_MS });
    await expect(
      page.locator('.console-offline-bar-row'),
    ).toHaveCount(1, { timeout: TRANSITION_TIMEOUT_MS });

    await goOnline(page, context, harness);

    await expect
      .poll(() => harness.commentCalls.length, {
        timeout: TRANSITION_TIMEOUT_MS,
      })
      .toBe(1);
    expect(harness.commentCalls[0]?.body).toMatch(COMMENT_TEXT);
    expect(harness.commentCalls[0]?.body).toMatch(UPLOADED_IMAGE_MARKDOWN);
    expect(harness.commentCalls[0]?.body).not.toMatch(HELD_MARKER);
    await expect(page.getByText(MISSING_FILES_NOTICE)).toHaveCount(0);
  });
});
