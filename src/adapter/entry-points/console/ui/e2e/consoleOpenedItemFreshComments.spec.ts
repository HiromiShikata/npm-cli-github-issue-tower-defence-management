import { expect, test } from '@playwright/test';
import type { IssueComment } from '../../../../../domain/usecases/adapter-interfaces/IssueRepository';
import {
  CONSOLE_E2E_PJCODE,
  refreshConsoleE2eSyncSnapshot,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const FRESH_COMMENTS_BUDGET_MS = 2000;
const SYNC_INTERVAL_MS = 60_000;

const buildComment = (id: number, body: string): IssueComment => ({
  id,
  author: 'developer',
  body,
  createdAt: new Date('2026-06-17T06:12:40.000Z'),
});

test('reopening an item in the same page shows comments added on the server after the first open once the next sync has stored them', async ({
  page,
}) => {
  const serverComments: IssueComment[] = [
    buildComment(1, 'Comment present when the item was first opened.'),
  ];
  const harness = await startConsoleE2eHarness({
    getIssueOrPullRequestComments: async () => [...serverComments],
  });
  try {
    await page.clock.install();
    await page.goto(harness.appUrl);
    const rows = page.locator('.console-item-row');
    await expect(rows.first()).toBeVisible();
    const detail = page.locator('.console-detail');

    await rows.first().click();
    await expect(
      detail.getByText('Comment present when the item was first opened.'),
    ).toBeVisible();

    await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
    await page.locator('.console-tab', { hasText: 'Awaiting Owner' }).click();
    await expect(rows.first()).toBeVisible();

    serverComments.push(
      buildComment(2, 'Comment added on the server after the first open.'),
    );

    await refreshConsoleE2eSyncSnapshot(harness.consoleDataOutputDir);
    const syncResponse = page.waitForResponse((response) =>
      response.url().includes(`/projects/${CONSOLE_E2E_PJCODE}/sync.json`),
    );
    await page.clock.fastForward(SYNC_INTERVAL_MS);
    await syncResponse;

    const reopenedAt = Date.now();
    await rows.first().click();
    await expect(
      detail.getByText('Comment added on the server after the first open.'),
    ).toBeVisible({ timeout: FRESH_COMMENTS_BUDGET_MS });
    expect(Date.now() - reopenedAt).toBeLessThan(FRESH_COMMENTS_BUDGET_MS);
  } finally {
    await harness.stop();
  }
});
