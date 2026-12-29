import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const firstStoryTaskTitle =
  'Serve the committed console UI bundle from serveConsole';
const secondStoryTaskTitle =
  'Auto-advance to the next non-empty console tab when one empties';
const workflowItemTitle =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';

const tabByLabel = (page: Page, label: string) =>
  page.locator('.console-tab', { hasText: label });

const storyRowByName = (page: Page, name: string) =>
  page.locator('.console-story-list-row', { hasText: name });

const openWorkflowItem = async (page: Page, harness: ConsoleE2eHarness) => {
  await page.goto(harness.appRootUrl);
  await tabByLabel(page, 'Workflow Blocker').click();
  await page
    .locator('.console-item-row', { hasText: workflowItemTitle })
    .click();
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

test('two different story items leave the action queue within two seconds after their five second undo windows', async ({
  page,
}, testInfo) => {
  const harness = await startConsoleE2eHarness({ githubWriteDelayMs: 7000 });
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
    );
    await expect
      .poll(
        () => harness.loadStats().githubRepositoryCallsByMethod.updateStatus,
      )
      .toBe(2);
    await savePoint(page, testInfo, 'two-items-queue-cleared');
  } finally {
    await harness.stop();
  }
});

test('a comment reaches the server before a status change on the same item', async ({
  page,
}, testInfo) => {
  const harness = await startConsoleE2eHarness({ githubWriteDelayMs: 7000 });
  try {
    await page.clock.install();
    await openWorkflowItem(page, harness);
    await page
      .locator('.console-composer-input')
      .fill('ordered latency comment');
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await page.getByTitle('Change agent or story').click();
    await page
      .getByRole('combobox', { name: 'Set status' })
      .selectOption('d1c19cce');
    await page.clock.runFor(5100);
    await expect
      .poll(() => harness.githubWriteOrder.slice(0, 2))
      .toEqual(['createCommentByUrl', 'updateStatus']);
    await savePoint(page, testInfo, 'comment-before-status');
  } finally {
    await harness.stop();
  }
});

test('creating a task while another action is pending leaves both actions out of the queue within two seconds', async ({
  page,
}, testInfo) => {
  const harness = await startConsoleE2eHarness({ githubWriteDelayMs: 7000 });
  try {
    await page.clock.install();
    await openWorkflowItem(page, harness);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await tabByLabel(page, 'Stories').click();
    const storyRow = storyRowByName(page, 'TDPM Console port');
    await storyRow
      .locator('.console-op-button', { hasText: 'Add task' })
      .click();
    const dialog = page.getByRole('dialog', {
      name: /Add task to TDPM Console port/,
    });
    await dialog
      .locator('.console-modal-input')
      .fill('latency task while close is pending');
    await dialog.getByRole('button', { name: 'Create' }).click();
    await page.clock.runFor(5100);
    await expect(page.locator('.console-action-toast-stack-entry')).toHaveCount(
      0,
    );
    await expect.poll(() => harness.createIssueCalls.length).toBe(1);
    await savePoint(page, testInfo, 'create-task-queue-cleared');
  } finally {
    await harness.stop();
  }
});

test('a story change leaves the action queue within two seconds after acceptance', async ({
  page,
}, testInfo) => {
  const harness = await startConsoleE2eHarness({ githubWriteDelayMs: 7000 });
  try {
    await page.clock.install();
    await page.goto(harness.appRootUrl);
    await tabByLabel(page, 'Stories').click();
    const storyRow = storyRowByName(page, 'TDPM Console port');
    await storyRow.getByRole('button', { name: 'Show tasks' }).click();
    const task = storyRow.locator('.console-story-task-row', {
      hasText: secondStoryTaskTitle,
    });
    await task
      .getByRole('combobox', { name: 'Set story' })
      .selectOption('28415d6c');
    await page.clock.runFor(5100);
    await expect(page.locator('.console-action-toast-stack-entry')).toHaveCount(
      0,
    );
    await expect.poll(() => harness.setStoryCalls.length).toBe(1);
    await savePoint(page, testInfo, 'story-change-queue-cleared');
  } finally {
    await harness.stop();
  }
});

test('a write failure after acceptance is shown in the failed action list', async ({
  page,
}, testInfo) => {
  const harness = await startConsoleE2eHarness({
    githubWriteDelayMs: 7000,
    githubWriteError: new Error('simulated GitHub write failure'),
  });
  try {
    await page.clock.install();
    await openWorkflowItem(page, harness);
    await page
      .locator('.console-composer-input')
      .fill('failed after acceptance');
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await page.clock.runFor(5100);
    await expect(
      page.locator('.console-action-toast-stack-entry'),
    ).toContainText('Operation failed: simulated GitHub write failure');
    await savePoint(page, testInfo, 'failed-write-visible');
  } finally {
    await harness.stop();
  }
});

test('an unreachable server holds the action and resends it successfully when reachable', async ({
  page,
}, testInfo) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.clock.install();
    await openWorkflowItem(page, harness);
    harness.cutNetwork();
    await page.locator('.console-composer-input').fill('held during outage');
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await page.clock.runFor(5100);
    await expect(page.locator('.console-offline-bar')).toContainText(
      '1 queued',
    );
    harness.restoreNetwork();
    await expect
      .poll(() =>
        harness.commentCalls.some((call) =>
          call.body.includes('held during outage'),
        ),
      )
      .toBe(true);
    await savePoint(page, testInfo, 'held-and-resent');
  } finally {
    await harness.stop();
  }
});
