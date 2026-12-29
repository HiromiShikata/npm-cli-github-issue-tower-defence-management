import { expect, type Page, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const firstStoryTaskTitle =
  'Serve the committed console UI bundle from serveConsole';
const secondStoryTaskTitle =
  'Auto-advance to the next non-empty console tab when one empties';
const thirdStoryTaskTitle =
  'Console latency fixture task for story reassignment';
const workflowItemTitle =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const failedPreparationItemTitle =
  'Add inline review comments on the related pull request diff';
const queuedItemTitle = 'Add telemetry to the TDPM cost dashboard';
const reassignedTaskIssueUrl =
  'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/870';
const reassignedStoryOptionId = 'a3b9c4d2';

const tabByLabel = (page: Page, label: string) =>
  page.locator('.console-tab', { hasText: label });

const storyRowByName = (page: Page, name: string) =>
  page.locator('.console-story-list-row', { hasText: name });

const openItemFromTab = async (
  page: Page,
  tabLabel: string,
  itemTitle: string,
) => {
  await tabByLabel(page, tabLabel).click();
  await page.locator('.console-item-row', { hasText: itemTitle }).click();
};

const savePoint = async (
  page: Page,
  testInfo: { outputPath: (name: string) => string },
  name: string,
) => {
  await page.screenshot({
    path: testInfo.outputPath(`${name}.png`),
    fullPage: true,
  });
};

test('keeps console actions ordered and responsive across the complete flow', async ({
  page,
}, testInfo) => {
  const harness = await startConsoleE2eHarness({
    githubWriteDelayMs: 2001,
    githubWriteDelayMsByMethod: { createCommentByUrl: 2002 },
    includeConsoleActionQueueLatencyFixture: true,
  });
  try {
    await page.clock.install();

    await page.goto(harness.appRootUrl);
    await tabByLabel(page, 'Stories').click();
    const storyRow = storyRowByName(page, 'TDPM Console port');
    await storyRow.getByRole('button', { name: 'Show tasks' }).click();
    const firstTask = storyRow.locator('.console-story-task-row', {
      hasText: firstStoryTaskTitle,
    });
    const secondTask = storyRow.locator('.console-story-task-row', {
      hasText: secondStoryTaskTitle,
    });
    await firstTask
      .getByRole('combobox', { name: 'Set status' })
      .selectOption('e9931e57');
    await secondTask
      .getByRole('combobox', { name: 'Set status' })
      .selectOption('c2d278b2');
    await page.clock.runFor(5100);
    await expect(page.locator('.console-action-toast-stack-entry')).toHaveCount(
      0,
      { timeout: 2000 },
    );
    await expect
      .poll(
        () => harness.loadStats().githubRepositoryCallsByMethod.updateStatus,
      )
      .toBe(2);
    await savePoint(page, testInfo, 'two-items-queue-cleared');

    await openItemFromTab(page, 'Workflow Blocker', workflowItemTitle);
    await page
      .locator('.console-composer-input')
      .fill('ordered latency comment');
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await page.getByTitle('Change agent or story').click();
    await page
      .getByRole('button', { name: 'Awaiting Workspace', exact: true })
      .click();
    await page.clock.runFor(5100);
    await expect
      .poll(() => JSON.stringify(harness.githubWriteOrder), { timeout: 10000 })
      .toContain('ordered latency comment');
    await expect
      .poll(
        () =>
          harness.githubWriteOrder.some(
            (write) => write.method === 'updateStatus',
          ),
        { timeout: 10000 },
      )
      .toBe(true);
    const userCommentWriteIndex = harness.githubWriteOrder.findIndex(
      (write) => write.body === 'ordered latency comment',
    );
    const statusWriteIndex = harness.githubWriteOrder.findIndex(
      (write, writeIndex) =>
        writeIndex > userCommentWriteIndex && write.method === 'updateStatus',
    );
    expect(userCommentWriteIndex).toBeLessThan(statusWriteIndex);
    await savePoint(page, testInfo, 'comment-before-status');

    await tabByLabel(page, 'Stories').click();
    const taskStoryRow = storyRowByName(page, 'TDPM Console port');
    await taskStoryRow
      .locator('.console-op-button', { hasText: 'Add task' })
      .click();
    const dialog = page.getByRole('dialog', {
      name: /Add task to TDPM Console port/,
    });
    await dialog
      .locator('.console-modal-input')
      .fill('latency task while close is pending');
    const createIssueCallsBeforeTask = harness.createIssueCalls.length;
    await dialog.getByRole('button', { name: 'Create' }).click();
    await page.clock.runFor(5100);
    await expect(page.locator('.console-action-toast-stack-entry')).toHaveCount(
      0,
      { timeout: 2000 },
    );
    await expect
      .poll(
        () =>
          harness.createIssueCalls
            .slice(createIssueCallsBeforeTask)
            .filter(
              (call) => call.title === 'latency task while close is pending',
            ).length,
        { timeout: 10000 },
      )
      .toBe(1);
    await savePoint(page, testInfo, 'create-task-queue-cleared');

    await tabByLabel(page, 'Stories').click();
    const storyChangeRow = storyRowByName(page, 'TDPM Console port');
    await storyChangeRow.getByRole('button', { name: 'Show tasks' }).click();
    const task = storyChangeRow.locator('.console-story-task-row', {
      hasText: thirdStoryTaskTitle,
    });
    const setStoryCallsBeforeChange = harness.setStoryCalls.length;
    await task
      .getByRole('combobox', { name: 'Set story' })
      .selectOption({ index: 3 });
    await page.clock.runFor(5100);
    await expect(page.locator('.console-action-toast-stack-entry')).toHaveCount(
      0,
      { timeout: 2000 },
    );
    await expect
      .poll(
        () =>
          harness.setStoryCalls
            .slice(setStoryCallsBeforeChange)
            .filter(
              (call) =>
                call.issueUrl === reassignedTaskIssueUrl &&
                call.storyOptionId === reassignedStoryOptionId,
            ).length,
        { timeout: 10000 },
      )
      .toBe(1);
    await savePoint(page, testInfo, 'story-change-queue-cleared');

    await openItemFromTab(
      page,
      'Failed Preparation',
      failedPreparationItemTitle,
    );
    const failedCloseCountBefore = harness.closeIssueCalls.length;
    harness.setGithubWriteError(new Error('simulated GitHub write failure'));
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.clock.runFor(5100);
    await page.clock.runFor(5100);
    const failedBar = page.locator('.console-offline-bar[data-state="failed"]');
    await expect.poll(() => failedBar.count()).toBe(1);
    await failedBar.locator('.console-offline-bar-summary').click();
    const failedPreparationRow = failedBar
      .locator(
        'li.console-offline-bar-row:not(.console-offline-bar-show-when-tight)',
      )
      .filter({ hasText: failedPreparationItemTitle });
    await expect(failedPreparationRow).toContainText(
      'simulated GitHub write failure',
    );
    await savePoint(page, testInfo, 'failed-write-visible');

    harness.setGithubWriteError(undefined);
    await page.getByRole('button', { name: 'Retry all' }).click();
    await page.clock.runFor(5100);
    await page.clock.runFor(5100);
    await expect(page.locator('.console-offline-bar')).toHaveCount(0);
    await expect
      .poll(() => harness.closeIssueCalls.length - failedCloseCountBefore, {
        timeout: 10000,
      })
      .toBe(1);
    await openItemFromTab(page, 'Queued', queuedItemTitle);
    harness.cutNetwork();
    await page.locator('.console-composer-input').fill('held during outage');
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await page.clock.runFor(5100);
    await expect(page.locator('.console-offline-bar')).toContainText(
      '1 queued',
    );
    const heldCommentCountBeforeRestore = harness.githubWriteOrder.filter(
      (write) => write.method === 'createCommentByUrl',
    ).length;
    harness.restoreNetwork();
    await expect
      .poll(
        () =>
          harness.githubWriteOrder.filter(
            (write) => write.method === 'createCommentByUrl',
          ).length - heldCommentCountBeforeRestore,
        { timeout: 10000 },
      )
      .toBe(1);
    await savePoint(page, testInfo, 'held-and-resent');
  } finally {
    await harness.stop();
  }
});
