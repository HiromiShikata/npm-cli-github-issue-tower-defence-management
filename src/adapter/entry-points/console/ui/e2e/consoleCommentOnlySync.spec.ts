import { expect, test } from '@playwright/test';
import type { IssueComment } from '../../../../../domain/usecases/adapter-interfaces/IssueRepository';
import {
  CONSOLE_E2E_COMMENT_SYNC_ITEM_URL,
  CONSOLE_E2E_REPO_NAME_WITH_OWNER,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const buildComment = (id: number, body: string): IssueComment => ({
  id,
  author: 'developer',
  body,
  createdAt: new Date(`2026-06-18T04:0${id}:00.000Z`),
});

const commentsRequestFor = (url: string, requestUrl: string): boolean =>
  requestUrl.includes('/api/comments') &&
  decodeURIComponent(requestUrl).includes(url);

test('prefetches comments for an unopened updated item and not an unchanged item', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    commentSync: { itemUrl: CONSOLE_E2E_COMMENT_SYNC_ITEM_URL },
  });
  const commentRequests: string[] = [];
  page.on('request', (request) => commentRequests.push(request.url()));
  try {
    await page.goto(harness.appRootUrl);
    await page.locator('.console-tab', { hasText: 'Todo by human' }).click();
    await expect(
      page.locator('.console-item-row', {
        hasText: 'Auto-advance to the next non-empty console tab',
      }),
    ).toBeVisible();
    commentRequests.length = 0;

    harness.addServerComment('A comment added while the item was unopened.');

    await expect
      .poll(
        () =>
          commentRequests.filter((requestUrl) =>
            commentsRequestFor(CONSOLE_E2E_COMMENT_SYNC_ITEM_URL, requestUrl),
          ).length,
        { timeout: 60_000 },
      )
      .toBeGreaterThan(0);
    expect(
      commentRequests.filter((requestUrl) =>
        commentsRequestFor(
          `https://github.com/${CONSOLE_E2E_REPO_NAME_WITH_OWNER}/issues/867`,
          requestUrl,
        ),
      ),
    ).toHaveLength(0);

    await page
      .locator('.console-item-row', {
        hasText: 'Auto-advance to the next non-empty console tab',
      })
      .click();
    await expect(
      page.getByText('A comment added while the item was unopened.'),
    ).toBeVisible({ timeout: 60_000 });
  } finally {
    await harness.stop();
  }
});

test('shows an arriving comment without changing the draft or reader position', async ({
  page,
}) => {
  const visibleComment = 'The comment that remains at the reader position.';
  const harness = await startConsoleE2eHarness({
    commentSync: {
      itemUrl: CONSOLE_E2E_COMMENT_SYNC_ITEM_URL,
      initialComments: [
        buildComment(1, visibleComment),
        buildComment(
          2,
          'Another existing comment with enough content to scroll.',
        ),
        buildComment(3, 'The last existing comment before the update arrives.'),
      ],
    },
  });
  const commentRequests: string[] = [];
  page.on('request', (request) => commentRequests.push(request.url()));
  try {
    await page.goto(harness.appRootUrl);
    await page.locator('.console-tab', { hasText: 'Todo by human' }).click();
    await page
      .locator('.console-item-row', {
        hasText: 'Auto-advance to the next non-empty console tab',
      })
      .click();
    await expect(page.getByText(visibleComment)).toBeVisible();
    await page
      .locator('.console-composer-input')
      .fill('Draft that must survive the incoming comment.');
    const comment = page.locator('.console-comment', {
      hasText: visibleComment,
    });
    await page.locator('.console-detail-body').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const before = await comment.boundingBox();
    expect(before).not.toBeNull();
    commentRequests.length = 0;

    harness.addServerComment('A second comment arrived while replying.');

    await expect
      .poll(
        () =>
          commentRequests.filter((requestUrl) =>
            commentsRequestFor(CONSOLE_E2E_COMMENT_SYNC_ITEM_URL, requestUrl),
          ).length,
        { timeout: 60_000 },
      )
      .toBeGreaterThan(0);
    await expect(
      page.getByText('A second comment arrived while replying.'),
    ).toBeVisible({ timeout: 60_000 });
    await expect(
      page.getByRole('status', { name: 'New comment arrived' }),
    ).toBeVisible();
    await expect(page.locator('.console-composer-input')).toHaveValue(
      'Draft that must survive the incoming comment.',
    );
    const after = await comment.boundingBox();
    expect(after).not.toBeNull();
    expect(after?.y).toBeCloseTo(before?.y ?? 0, 0);
  } finally {
    await harness.stop();
  }
});
