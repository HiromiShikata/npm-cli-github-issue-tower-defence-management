import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { ACTION_TOAST_DELAY_MS } from '../src/features/console/logic/actionToast';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const HELD_FILE_NAME = 'held-shot.png';
const COMMENT_TEXT = 'comment written while offline';
const TRANSITION_TIMEOUT_MS = 3_000;
// A queued action is sent only after its undo countdown ends, so the wait for
// the undo toast to clear is bounded by that countdown plus one transition.
const UNDO_TOAST_CLEAR_TIMEOUT_MS = ACTION_TOAST_DELAY_MS + TRANSITION_TIMEOUT_MS;
const MISSING_FILES_NOTICE = /no longer stored in this browser/;
const HELD_MARKER = /held-attachment:/;
const UPLOADED_IMAGE_MARKDOWN =
  /!\[held-shot\.png\]\(https:\/\/github\.com\/user-attachments\/assets\/[^)]+\)/;

const tabByLabel = (page: Page, label: string) =>
  page.locator('.console-tab', { hasText: label });

const itemRowByText = (page: Page, text: string) =>
  page.locator('.console-item-row', { hasText: text });

const offlineBarRows = (page: Page) => page.locator('.console-offline-bar-row');

const offlineBarSummary = (page: Page) =>
  page.locator('.console-offline-bar-summary');

const expandOfflineBar = async (page: Page): Promise<void> => {
  const summary = offlineBarSummary(page);
  await expect(summary).toBeVisible({ timeout: TRANSITION_TIMEOUT_MS });
  if ((await summary.getAttribute('aria-expanded')) !== 'true') {
    await summary.click({ timeout: TRANSITION_TIMEOUT_MS });
  }
};

const commentButton = (page: Page) =>
  page.getByRole('button', { name: 'Comment', exact: true });

const commentAndCloseButton = (page: Page) =>
  page.getByRole('button', { name: 'Comment & Close', exact: true });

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

  test('a held image shared by a queued comment and a queued comment-and-close stays until the comment-and-close is delivered, and the comment, its image and the close are each sent once, with no missing-files notice', async ({
    page,
    context,
  }) => {
    await page.goto(harness.appRootUrl);
    await tabByLabel(page, 'Workflow Blocker').click();
    await itemRowByText(page, ITEM_TITLE).click();
    const composer = page.locator('.console-composer-input');
    if ((await composer.count()) === 0) {
      await page.locator('.console-composer-toggle').click();
    }
    await expect(composer).toBeVisible({ timeout: TRANSITION_TIMEOUT_MS });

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
    const heldComposerValue = await composer.inputValue();

    await commentButton(page).click({ timeout: TRANSITION_TIMEOUT_MS });
    await expandOfflineBar(page);
    await expect(offlineBarRows(page)).toHaveCount(1, {
      timeout: TRANSITION_TIMEOUT_MS,
    });
    await expect(composer).toHaveValue('', { timeout: TRANSITION_TIMEOUT_MS });

    await composer.fill(heldComposerValue);
    await expect(commentAndCloseButton(page)).toBeEnabled({
      timeout: TRANSITION_TIMEOUT_MS,
    });
    await expandOfflineBar(page);
    const rowsBeforeCommentAndClose = await offlineBarRows(page).count();
    await commentAndCloseButton(page).click({ timeout: TRANSITION_TIMEOUT_MS });
    await expect(offlineBarRows(page)).toHaveCount(
      rowsBeforeCommentAndClose + 2,
      { timeout: TRANSITION_TIMEOUT_MS },
    );

    await offlineBarRows(page)
      .first()
      .getByRole('button', { name: /^Discard / })
      .click({ timeout: TRANSITION_TIMEOUT_MS });
    await expect(offlineBarRows(page)).toHaveCount(
      rowsBeforeCommentAndClose + 1,
      { timeout: TRANSITION_TIMEOUT_MS },
    );
    await expect(page.locator('.console-action-toast-stack-entry')).toHaveCount(
      0,
      { timeout: UNDO_TOAST_CLEAR_TIMEOUT_MS },
    );

    await goOnline(page, context, harness);

    await expect
      .poll(() => harness.commentCalls.length, {
        timeout: TRANSITION_TIMEOUT_MS,
      })
      .toBe(1);
    await expect
      .poll(() => harness.closeIssueCalls.length, {
        timeout: TRANSITION_TIMEOUT_MS,
      })
      .toBe(1);
    expect(harness.commentCalls[0]?.body).toMatch(COMMENT_TEXT);
    expect(harness.commentCalls[0]?.body).toMatch(UPLOADED_IMAGE_MARKDOWN);
    expect(harness.commentCalls[0]?.body).not.toMatch(HELD_MARKER);
    await expect(page.getByText(MISSING_FILES_NOTICE)).toHaveCount(0);
  });
});
