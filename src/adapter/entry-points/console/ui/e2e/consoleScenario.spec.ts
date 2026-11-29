import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import {
  CONSOLE_E2E_AWAITING_OWNER_PR_URL,
  CONSOLE_E2E_PJCODE,
  CONSOLE_E2E_REFERENCE_LINK_URL,
  CONSOLE_E2E_REPO_NAME_WITH_OWNER,
  CONSOLE_E2E_SECOND_PJCODE,
  CONSOLE_E2E_TOKEN,
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

let harness: ConsoleE2eHarness;

test.beforeAll(async () => {
  harness = await startConsoleE2eHarness();
});

test.afterAll(async () => {
  if (harness !== undefined) {
    await harness.stop();
  }
});

const activeTabLabel = (page: Page) =>
  page.locator('.console-tab[data-active="true"] .console-tab-label');

const tabByLabel = (page: Page, label: string) =>
  page.locator('.console-tab', { hasText: label });

const tabBadge = (page: Page, label: string) =>
  tabByLabel(page, label).locator('.console-tab-badge');

const itemRowByText = (page: Page, text: string) =>
  page.locator('.console-item-row', { hasText: text });

test('shows CI and conflict badges in the directly opened PR detail header', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Awaiting Owner').click();
  await itemRowByText(
    page,
    'Serve the committed console UI bundle from serveConsole',
  ).click();

  const title = page.locator('.console-detail-title');
  await expect(title.getByText('CI failing')).toHaveCount(0);

  await expect(title.getByText('Conflict')).toHaveCount(0);
  await expect(
    page.locator('.console-detail-topline').getByText('Conflict'),
  ).toBeVisible();

  const topline = page.locator('.console-detail-topline');
  await expect(topline.getByText('CI failing')).toBeVisible();
  await expect(topline.getByText(/missing: build, test/)).toBeVisible();
  await expect(topline.getByText('Out of date')).toBeVisible();

  await page.locator('.console-detail').screenshot({
    path: '/tmp/after-pr-detail-header.png',
  });
});

test('processing tabs drives auto-advance and keeps emptied badges at zero', async ({
  page,
}) => {
  await page.goto(harness.appUrl);

  await expect(activeTabLabel(page)).toHaveText('Awaiting Owner');
  await expect(tabBadge(page, 'Awaiting Owner')).toHaveText('2');
  await expect(tabBadge(page, 'Failed Preparation')).toHaveText('1');
  await expect(tabBadge(page, 'Todo by human')).toHaveText('1');

  await itemRowByText(
    page,
    'Serve the committed console UI bundle from serveConsole',
  ).click();
  const approveButton = page
    .locator('.console-op-button', { hasText: 'Approve' })
    .first();
  await expect(approveButton).toBeVisible();
  await approveButton.click();

  await expect(activeTabLabel(page)).toHaveText('Awaiting Owner');
  await expect(approveButton).toBeVisible({ timeout: 8000 });
  await approveButton.click();

  await expect(activeTabLabel(page)).toHaveText('Failed Preparation', {
    timeout: 8000,
  });
  await expect(tabByLabel(page, 'Awaiting Owner')).toHaveCount(0, {
    timeout: 8000,
  });

  await tabByLabel(page, 'Todo by human').click();
  await expect(activeTabLabel(page)).toHaveText('Todo by human');
  await expect(tabByLabel(page, 'Awaiting Owner')).toHaveCount(0);
  await expect(tabBadge(page, 'Todo by human')).toHaveText('1');

  await tabByLabel(page, 'Failed Preparation').click();
  await expect(activeTabLabel(page)).toHaveText('Failed Preparation');
  await expect(tabByLabel(page, 'Awaiting Owner')).toHaveCount(0);
  await expect(tabBadge(page, 'Failed Preparation')).toHaveText('1');
});

test('renders the Todo by human tab as leftmost and shows Workflow Blocker detail operations', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Workflow Blocker').click();

  await expect(activeTabLabel(page)).toHaveText('Workflow Blocker');
  await expect(tabBadge(page, 'Workflow Blocker')).toHaveText('1');

  const labels = page.locator('.console-tab .console-tab-label');
  const labelsText = await labels.allTextContents();
  const todoByHumanIdx = labelsText.indexOf('Todo by human');
  expect(todoByHumanIdx).toBe(0);

  await expect(page.locator('.console-tab-count-heading')).toHaveCount(0);

  await itemRowByText(
    page,
    'Resolve the shared GitHub token rate-limit exhaustion blocker',
  ).click();

  await expect(
    page.locator('.console-op-button', { hasText: /^Awaiting Workspace$/ }),
  ).toBeVisible();
  await expect(
    page.locator('.console-op-button', { hasText: 'Close as not planned' }),
  ).toBeVisible();
  await expect(
    page.locator('.console-op-button', { hasText: '+1h' }),
  ).toBeVisible();
  await expect(
    page.locator('.console-op-button', { hasText: '+3h' }),
  ).toBeVisible();
  await expect(
    page.locator('.console-op-button', { hasText: '+6h' }),
  ).toBeVisible();
  await expect(
    page.locator('.console-op-button', { hasText: '+1d' }),
  ).toBeVisible();
  await expect(
    page.locator('.console-op-button', { hasText: '+2d' }),
  ).toBeVisible();
  await expect(
    page.locator('.console-op-button', { hasText: '+3d' }),
  ).toBeVisible();
  await expect(
    page.locator('.console-op-button', { hasText: '+5d' }),
  ).toBeVisible();
  await expect(
    page.locator('.console-op-button', { hasText: '+1mo' }),
  ).toBeVisible();
});

test('shows CI, conflict and out-of-date badges in the related PR header', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Failed Preparation').click();
  await itemRowByText(
    page,
    'Add inline review comments on the related pull request diff',
  ).click();

  const prHeader = page.locator('.console-pr-header').first();
  await expect(prHeader.getByText('CI failing')).toBeVisible();
  await expect(prHeader.getByText(/missing: build, test/)).toBeVisible();
  await expect(prHeader.getByText('Conflict')).toBeVisible();
  await expect(prHeader.getByText('Out of date')).toBeVisible();

  const openPullRequestLink = prHeader.getByRole('link', { name: 'open' });
  await expect(openPullRequestLink).toBeVisible();
  await expect(openPullRequestLink).toHaveAttribute(
    'href',
    /\/pull\/\d+(\/|$)/,
  );

  await prHeader.screenshot({
    path: '/tmp/after-related-pr-header.png',
  });
});

test('collects an inline comment on a related pull request diff without hover on a touch viewport, enabling Reject and submitting it as request-changes', async ({
  browser,
}) => {
  const touchContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await touchContext.newPage();

  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Failed Preparation').click();
  await itemRowByText(
    page,
    'Add inline review comments on the related pull request diff',
  ).click();

  const changedFile = page
    .locator('.console-file-row', {
      hasText: 'index.css',
    })
    .first();
  await expect(changedFile).toBeVisible();
  await changedFile.click();

  const commentButton = page.locator('.console-diff-comment-button').first();
  await expect(commentButton).toBeVisible();
  const opacity = await commentButton.evaluate(
    (element) => window.getComputedStyle(element).opacity,
  );
  expect(Number(opacity)).toBeGreaterThan(0);

  const rejectButton = page
    .locator('.console-op-button', { hasText: 'Reject' })
    .first();
  await expect(rejectButton).toBeDisabled();

  await commentButton.click();
  await page
    .locator('.console-diff-composer-input')
    .fill('Please verify this opacity change on touch devices.');
  await page.locator('.console-diff-composer-submit').click();

  await expect(page.locator('.console-diff-composer-posted')).toHaveText(
    'Comment saved.',
  );

  expect(harness.reviewCommentCalls).toHaveLength(0);

  await expect(rejectButton).toBeEnabled();
  await rejectButton.click();

  await expect
    .poll(() => harness.requestChangesCalls.length, { timeout: 10000 })
    .toBe(1);
  expect(harness.requestChangesCalls[0].url).toBe(
    'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/pull/912',
  );
  expect(harness.requestChangesCalls[0].body).toContain(
    'Please verify this opacity change on touch devices.',
  );
  expect(harness.requestChangesCalls[0].body.length).toBeGreaterThan(0);

  await touchContext.close();
});

test('restores a todo-by-human item when a stale done overlay entry predates the snapshot generatedAt and the item is still present (self-heal)', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await expect(tabByLabel(page, 'Todo by human')).toBeVisible();

  await page.evaluate(() => {
    localStorage.setItem(
      'pv_overlay_acme',
      JSON.stringify({
        PVTI_lADOABCD1234zgTODO00869: {
          done: true,
          ts: Date.parse('2026-06-18T00:30:00.000Z'),
          mode: 'todo-by-human',
        },
      }),
    );
  });
  await page.reload();

  await expect(tabByLabel(page, 'Todo by human')).toBeVisible();
  await expect(tabBadge(page, 'Todo by human')).toHaveText('1');

  await tabByLabel(page, 'Todo by human').click();
  await expect(
    itemRowByText(
      page,
      'Auto-advance to the next non-empty console tab when one empties',
    ),
  ).toBeVisible();
});

test('opens the comment input with the item detail, keeps it on screen while the item body scrolls, and gives the height back when it is closed', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Workflow Blocker').click();
  await itemRowByText(
    page,
    'Resolve the shared GitHub token rate-limit exhaustion blocker',
  ).click();

  const composerToggle = page.locator('.console-composer-toggle');
  await expect(composerToggle).toBeInViewport();
  await expect(page.locator('.console-composer-input')).toBeInViewport();

  const dockBox = await page.locator('.console-detail-dock').boundingBox();
  const toggleBox = await composerToggle.boundingBox();
  if (dockBox === null || toggleBox === null) {
    throw new Error('the dock and its comment control must both be laid out');
  }
  expect(toggleBox.x).toBeGreaterThan(dockBox.x + dockBox.width / 2);
  expect(
    dockBox.x + dockBox.width - (toggleBox.x + toggleBox.width),
  ).toBeLessThan(32);

  await composerToggle.click();
  await expect(page.locator('.console-composer-input')).toHaveCount(0);
  await expect(composerToggle).toBeInViewport();

  await composerToggle.click();
  await expect(page.locator('.console-composer-input')).toBeInViewport();

  const dockHeightBeforePosting = (
    await page.locator('.console-detail-dock').boundingBox()
  )?.height;
  await page
    .locator('.console-composer-input')
    .fill('The dock must not grow with every comment.');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();

  const postedComment = page.locator('.console-comment', {
    hasText: 'The dock must not grow with every comment.',
  });
  await expect(postedComment).toHaveCount(1);
  await expect(
    page.locator('.console-detail-dock .console-comment'),
  ).toHaveCount(0);
  await expect(page.locator('.console-comment-list')).toContainText(
    'The dock must not grow with every comment.',
  );
  const dockHeightAfterPosting = (
    await page.locator('.console-detail-dock').boundingBox()
  )?.height;
  expect(dockHeightAfterPosting).toBe(dockHeightBeforePosting);
});

test('renders the stories tab with non-gray stories, their open item counts, and an add-task button', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Stories').click();
  await expect(activeTabLabel(page)).toHaveText('Stories');

  const tdpmRow = page.locator('.console-story-list-row', {
    hasText: 'TDPM Console port',
  });
  await expect(tdpmRow.locator('.console-story-count')).toHaveText('4');
  await expect(
    tdpmRow.locator('.console-op-button', { hasText: 'Add task' }),
  ).toBeVisible();

  await expect(tdpmRow.locator('a.console-storytag')).toHaveCount(0);
  await expect(tdpmRow.locator('.console-storytag')).toBeVisible();

  const publishRow = page.locator('.console-story-list-row', {
    hasText: 'Publish product documentation site',
  });
  await expect(publishRow.locator('.console-story-count')).toHaveText('1');
  await expect(publishRow.locator('a.console-storytag')).toHaveCount(0);
  await expect(publishRow.locator('span.console-storytag')).toBeVisible();

  await expect(
    page.locator('.console-story-list-row', {
      hasText: 'regular / workflow improvement',
    }),
  ).toHaveCount(0);
});

test('shows and hides gray stories with the Archived toggle switch on the stories tab', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Stories').click();
  await expect(activeTabLabel(page)).toHaveText('Stories');

  const archivedSwitch = page.getByRole('switch', { name: 'Archived' });
  await expect(archivedSwitch).toBeVisible();
  await expect(archivedSwitch).not.toBeChecked();

  await expect(
    page.locator('.console-story-list-row', {
      hasText: 'regular / workflow improvement',
    }),
  ).toHaveCount(0);

  await archivedSwitch.click();

  await expect(archivedSwitch).toBeChecked();
  await expect(
    page.locator('.console-story-list-row', {
      hasText: 'regular / workflow improvement',
    }),
  ).toBeVisible();

  await archivedSwitch.click();

  await expect(archivedSwitch).not.toBeChecked();
  await expect(
    page.locator('.console-story-list-row', {
      hasText: 'regular / workflow improvement',
    }),
  ).toHaveCount(0);
});

test('creates an issue for a story when the add-task button and form are used', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Stories').click();

  const tdpmRow = page.locator('.console-story-list-row', {
    hasText: 'TDPM Console port',
  });
  await tdpmRow.locator('.console-op-button', { hasText: 'Add task' }).click();

  const addTaskDialog = page.getByRole('dialog', {
    name: /Add task to TDPM Console port/,
  });
  await addTaskDialog
    .locator('.console-modal-input')
    .fill('New task for TDPM Console port');
  await addTaskDialog.getByRole('button', { name: 'Create' }).click();

  await expect
    .poll(() => harness.createIssueCalls.length, { timeout: 10000 })
    .toBe(1);
  expect(harness.createIssueCalls[0].title).toBe(
    'New task for TDPM Console port',
  );
  expect(harness.createIssueCalls[0].org).toBe('HiromiShikata');
  expect(harness.createIssueCalls[0].repo).toBe(
    'npm-cli-github-issue-tower-defence-management',
  );
  expect(harness.createIssueCalls[0].assignees).toContain('test-user');
});

test('opens a fullscreen-overlay modal when the console header new-task button is clicked', async ({
  page,
}) => {
  await page.goto(harness.appUrl);

  const initialCreateCount = harness.createIssueCalls.length;

  const newTaskButton = page.locator('.console-task-create-button');
  await expect(newTaskButton).toBeVisible();
  await newTaskButton.click();

  const containerPosition = await page.evaluate(() => {
    const el = document.querySelector('.console-task-create-dialog-container');
    if (el === null) return null;
    return window.getComputedStyle(el).position;
  });
  expect(containerPosition).toBe('fixed');

  await page
    .getByRole('textbox', { name: /title/i })
    .fill('My console header task');

  await page.getByRole('button', { name: /^create$/i }).click();

  await expect
    .poll(() => harness.createIssueCalls.length, { timeout: 10000 })
    .toBe(initialCreateCount + 1);
  expect(harness.createIssueCalls.at(-1)?.title).toBe('My console header task');
});

test('create-task dialog submits agent, body, and file attachment correctly', async ({
  page,
}) => {
  await page.goto(harness.appUrl);

  const initialCreateCount = harness.createIssueCalls.length;
  const initialAgentCount = harness.setAgentCalls.length;
  const initialUploadCount = harness.uploadAttachmentCalls.length;
  const initialCommentCount = harness.commentCalls.length;

  const newTaskButton = page.locator('.console-task-create-button');
  await expect(newTaskButton).toBeVisible();
  await newTaskButton.click();

  const dialog = page.getByRole('dialog', { name: /create new task/i });
  await expect(dialog).toBeVisible();

  const developerButton = dialog.getByRole('button', { name: /developer/i });
  await expect(developerButton).toBeVisible();
  await expect(developerButton).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('textbox', { name: /body/i }).fill('My task body');
  const fileInput = dialog.locator('input[type="file"]');
  await expect(fileInput).toBeAttached();
  expect(await fileInput.getAttribute('multiple')).not.toBeNull();

  await page
    .getByRole('textbox', { name: /title/i })
    .fill('Task with all fields');

  await developerButton.click();
  await expect(developerButton).toHaveAttribute('aria-pressed', 'true');

  await fileInput.setInputFiles({
    name: 'fixture-attachment.png',
    mimeType: 'image/png',
    buffer: Buffer.from('fake-png-content'),
  });

  await page.getByRole('button', { name: /^create$/i }).click();

  await expect
    .poll(() => harness.createIssueCalls.length, { timeout: 10000 })
    .toBe(initialCreateCount + 1);
  const created = harness.createIssueCalls.at(-1);
  expect(created?.title).toBe('Task with all fields');
  expect(created?.body).toMatch(
    /^My task body\n<!-- tdpm-create-action-id: [^ ]+ -->$/,
  );

  await expect
    .poll(() => harness.setAgentCalls.length, { timeout: 10000 })
    .toBe(initialAgentCount + 1);
  expect(harness.setAgentCalls.at(-1)?.agentOptionId).toBe('agt00001');

  await expect
    .poll(() => harness.uploadAttachmentCalls.length, { timeout: 10000 })
    .toBe(initialUploadCount + 1);
  expect(harness.uploadAttachmentCalls.at(-1)?.fileName).toBe(
    'fixture-attachment.png',
  );

  await expect
    .poll(() => harness.commentCalls.length, { timeout: 10000 })
    .toBe(initialCommentCount + 1);
  expect(harness.commentCalls.at(-1)?.body).toContain('fixture-attachment.png');
});

test('restores draft title when the create-task dialog is cancelled and reopened', async ({
  page,
}) => {
  await page.goto(harness.appUrl);

  const newTaskButton = page.locator('.console-task-create-button');
  await expect(newTaskButton).toBeVisible();
  await newTaskButton.click();

  await page
    .getByRole('textbox', { name: /title/i })
    .fill('Draft title to restore');

  await page.getByRole('button', { name: /^cancel$/i }).click();
  await expect(
    page.getByRole('dialog', { name: /create new task/i }),
  ).toHaveCount(0);

  await newTaskButton.click();

  await expect(page.getByRole('textbox', { name: /title/i })).toHaveValue(
    'Draft title to restore',
  );
});

test('creates a new story when the add-story button and form are used', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Stories').click();

  await page
    .locator('.console-add-story-section .console-op-button', {
      hasText: 'Add story',
    })
    .click();

  const addStoryDialog = page.getByRole('dialog', { name: 'Add story' });
  await addStoryDialog.locator('.console-modal-input').fill('My new story');
  await addStoryDialog.getByRole('button', { name: 'Create' }).click();

  await expect
    .poll(() => harness.addStoryCalls.length, { timeout: 10000 })
    .toBe(1);
  expect(harness.addStoryCalls[0].storyName).toBe('My new story');

  await expect(page.getByRole('dialog', { name: 'Add story' })).toHaveCount(0);

  await expect(
    page.locator('.console-story-list-row', { hasText: 'My new story' }),
  ).toBeVisible();
});

test('changes the color of a story row via the color palette in the stories tab', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Stories').click();

  const tdpmRow = page.locator('.console-story-list-row', {
    hasText: 'TDPM Console port',
  });
  await expect(tdpmRow).toBeVisible();

  const overflowBtn = tdpmRow.getByRole('button', { name: 'More options' });
  await expect(overflowBtn).toBeVisible();
  await overflowBtn.click();

  const changeColorButton = tdpmRow.getByRole('menuitem', {
    name: 'Change color',
  });
  await expect(changeColorButton).toBeVisible();

  await changeColorButton.click();

  const palette = page.locator('.console-story-color-palette');
  await expect(palette).toBeVisible();

  const swatches = palette.locator('.console-story-color-swatch');
  await expect(swatches).toHaveCount(8);

  const graySwatch = swatches.filter({ hasText: 'disable' });
  await expect(graySwatch).toHaveCount(1);

  const greenSwatch = palette.locator('[aria-label="GREEN"]');
  await greenSwatch.click();

  await expect
    .poll(() => harness.storyColorCalls.length, { timeout: 10000 })
    .toBe(1);
  expect(harness.storyColorCalls[0].storyOptionId).toBe('1491051e');
  expect(harness.storyColorCalls[0].newColor).toBe('GREEN');

  await expect(page.locator('.console-story-color-palette')).toHaveCount(0);
});

test('shows queued items grouped by story with colored status badges and navigates to detail on row click', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Queued').click();
  await expect(activeTabLabel(page)).toHaveText('Queued');
  await expect(tabBadge(page, 'Queued')).toHaveText('2');

  const awaitingRow = itemRowByText(
    page,
    'Add telemetry to the TDPM cost dashboard',
  );
  const prepRow = itemRowByText(
    page,
    'Migrate the rate-limit store to a shared Redis backend',
  );
  await expect(awaitingRow).toBeVisible();
  await expect(prepRow).toBeVisible();

  const awaitingStatusBadge = awaitingRow
    .locator('.console-queued-item-badge')
    .first();
  await expect(awaitingStatusBadge).toHaveText('Awaiting Workspace');
  const awaitingStyle = await awaitingStatusBadge.getAttribute('style');
  expect(awaitingStyle).toContain('rgba(56, 139, 253');

  const prepStatusBadge = prepRow.locator('.console-queued-item-badge').first();
  await expect(prepStatusBadge).toHaveText('Preparation');
  const prepStyle = await prepStatusBadge.getAttribute('style');
  expect(prepStyle).toContain('rgba(187, 128, 9');

  const prepAgentBadge = prepRow.locator('.console-queued-item-badge').nth(1);
  await expect(prepAgentBadge).toHaveText('developer');

  await awaitingRow.click();
  await expect(page).toHaveURL(/PVTI_lADOABCD1234zgQUE00930/, {
    timeout: 3000,
  });
});

test('moves a prs-tab item to Awaiting Workspace via the list-level ok & Awaiting Workspace button without opening the detail view', async ({
  page,
}) => {
  await page.goto(harness.appUrl);

  await expect(activeTabLabel(page)).toHaveText('Awaiting Owner');

  const listLevelButton = page
    .locator('.console-list .console-op-button', {
      hasText: 'ok & Awaiting Workspace',
    })
    .first();
  await expect(listLevelButton).toBeVisible();

  await expect(page.locator('.console-detail')).toHaveCount(0);

  await listLevelButton.click();

  await expect
    .poll(
      () =>
        harness.commentCalls.some(
          (c) => c.url === CONSOLE_E2E_AWAITING_OWNER_PR_URL && c.body === 'ok',
        ),
      { timeout: 10000 },
    )
    .toBe(true);
});

test('removes the list item immediately when ok & Awaiting Workspace is clicked from the list', async ({
  page,
}) => {
  await page.goto(harness.appUrl);

  const listButtons = page.locator('.console-list .console-op-button', {
    hasText: 'ok & Awaiting Workspace',
  });
  await expect(listButtons).toHaveCount(2);

  await listButtons.first().click();

  await expect(listButtons).toHaveCount(1);
});

test('posts a comment and moves the item to Awaiting Workspace when the Comment & Awaiting Workspace button is clicked', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Workflow Blocker').click();
  await itemRowByText(
    page,
    'Resolve the shared GitHub token rate-limit exhaustion blocker',
  ).click();

  await expect(page.locator('.console-composer-input')).toBeInViewport();
  await page
    .locator('.console-composer-input')
    .fill('handing off to awaiting workspace');

  await page
    .getByRole('button', { name: 'Comment & Awaiting Workspace', exact: true })
    .click();

  await expect
    .poll(
      () =>
        harness.commentCalls.some(
          (c) =>
            c.body.startsWith('handing off to awaiting workspace\n\n') &&
            c.body.includes('<!-- tdpm-console-elapsed-time -->'),
        ),
      { timeout: 10000 },
    )
    .toBe(true);

  await expect(tabByLabel(page, 'Workflow Blocker')).toHaveCount(0, {
    timeout: 8000,
  });
});

test('posts a comment and closes the item when the Comment & Close button is used', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Workflow Blocker').click();
  await itemRowByText(
    page,
    'Resolve the shared GitHub token rate-limit exhaustion blocker',
  ).click();

  await page.locator('.console-composer-input').fill('closing with comment');

  await page
    .getByRole('button', { name: 'Comment & Close', exact: true })
    .click();

  await expect
    .poll(
      () =>
        harness.commentCalls.some(
          (c) =>
            c.body.startsWith('closing with comment\n\n') &&
            c.body.includes('<!-- tdpm-console-elapsed-time -->'),
        ),
      { timeout: 10000 },
    )
    .toBe(true);

  await expect
    .poll(
      () =>
        harness.closeIssueCalls.some(
          (url) =>
            url ===
            'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/720',
        ),
      { timeout: 8000 },
    )
    .toBe(true);
});

test('posts an ok comment and closes the item when the OK & Close button is used', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Workflow Blocker').click();
  await itemRowByText(
    page,
    'Resolve the shared GitHub token rate-limit exhaustion blocker',
  ).click();

  await page.getByRole('button', { name: 'OK & Close', exact: true }).click();

  await expect
    .poll(
      () =>
        harness.commentCalls.some(
          (c) =>
            c.url ===
              'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/720' &&
            c.body.startsWith('ok\n\n') &&
            c.body.includes('<!-- tdpm-console-elapsed-time -->'),
        ),
      { timeout: 10000 },
    )
    .toBe(true);

  await expect
    .poll(
      () =>
        harness.closeIssueCalls.some(
          (url) =>
            url ===
            'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/720',
        ),
      { timeout: 8000 },
    )
    .toBe(true);
});

test('posts an ok comment and moves the item to Awaiting Workspace when the ok & Awaiting Workspace button is clicked', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Workflow Blocker').click();
  await itemRowByText(
    page,
    'Resolve the shared GitHub token rate-limit exhaustion blocker',
  ).click();

  await expect(page.locator('.console-composer-input')).toBeInViewport();

  await page
    .getByRole('button', { name: 'ok & Awaiting Workspace', exact: true })
    .click();

  await expect
    .poll(
      () =>
        harness.commentCalls.some(
          (c) =>
            c.url ===
              'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/720' &&
            c.body.startsWith('ok\n\n') &&
            c.body.includes('<!-- tdpm-console-elapsed-time -->'),
        ),
      { timeout: 10000 },
    )
    .toBe(true);

  await expect(tabByLabel(page, 'Workflow Blocker')).toHaveCount(0, {
    timeout: 8000,
  });
});

test('project switcher appears at the left end of the tab bar and opens a dropdown on click', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  const nav = page.locator('nav.console-tabbar');
  const topRow = nav.locator('.console-tabbar-top');
  await expect(topRow).toBeVisible();

  const pjnameDiv = topRow.locator('.console-tab-pjname');
  await expect(pjnameDiv).toBeVisible();

  const firstTopChild = topRow.locator(':scope > *').first();
  await expect(firstTopChild).toHaveClass(/console-tab-pjname/);

  await expect(page.locator('.console-tab-pjname-dropdown')).toHaveCount(0);

  await pjnameDiv.locator('button').click();

  await expect(page.locator('.console-tab-pjname-dropdown')).toBeVisible();
});

test('project switcher dropdown options have adequate touch target height of at least 40px', async ({
  page,
}) => {
  await page.route('**/api/projects', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        pjcodes: ['acme', 'beta', 'gamma'],
        projectUrls: null,
        fleetTaskCreateUrl: null,
      }),
    });
  });

  await page.goto(harness.appRootUrl);

  const pjnameDiv = page.locator('.console-tab-pjname');
  await pjnameDiv.locator('button').click();

  const dropdown = page.locator('.console-tab-pjname-dropdown');
  await expect(dropdown).toBeVisible();

  const firstOption = page.locator('.console-tab-pjname-option').first();
  await expect(firstOption).toBeVisible();

  const box = await firstOption.boundingBox();
  if (box === null) {
    throw new Error('.console-tab-pjname-option must be laid out');
  }
  expect(box.height).toBeGreaterThanOrEqual(40);
});

test('deletes all comments when the dangerous actions panel is opened and the delete button is clicked', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Workflow Blocker').click();
  await itemRowByText(
    page,
    'Resolve the shared GitHub token rate-limit exhaustion blocker',
  ).click();

  const dangerToggle = page.locator('.console-op-button', { hasText: '⚠' });
  await expect(dangerToggle).toBeVisible();

  await dangerToggle.click();

  const deleteButton = page.locator('.console-op-button', {
    hasText: 'Delete All Comments',
  });
  await expect(deleteButton).toBeVisible();

  await deleteButton.click();

  await expect(deleteButton).toHaveCount(0);

  await expect
    .poll(() => harness.deleteAllCommentsCalls.length, { timeout: 10000 })
    .toBe(1);

  expect(harness.deleteAllCommentsCalls[0].issueUrl).toContain('/issues/720');
});

test('shows fleet task create button and creates issue via dialog when title is submitted', async ({
  browser,
}) => {
  const fleetUrl = 'https://github.com/HiromiShikata/secretary/issues/new';
  const localHarness = await startConsoleE2eHarness({
    fleetTaskCreateUrl: fleetUrl,
  });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    await page.goto(localHarness.appRootUrl);
    const button = page.locator('.console-tab-fleet-task-create-link');
    await expect(button).toBeVisible();
    await expect(button).toHaveAttribute('type', 'button');

    await button.click();

    const containerPosition = await page.evaluate(() => {
      const el = document.querySelector(
        '.console-fleet-task-create-dialog-container',
      );
      if (el === null) return null;
      return window.getComputedStyle(el).position;
    });
    expect(containerPosition).toBe('fixed');

    await page.getByRole('textbox', { name: /title/i }).fill('My fleet task');

    const initialCount = localHarness.createIssueCalls.length;
    await page.getByRole('button', { name: /^create$/i }).click();

    await expect
      .poll(() => localHarness.createIssueCalls.length, { timeout: 10000 })
      .toBe(initialCount + 1);

    const call = localHarness.createIssueCalls.at(-1);
    expect(call?.org).toBe('HiromiShikata');
    expect(call?.repo).toBe('secretary');
    expect(call?.title).toBe('My fleet task');

    await expect(
      page.locator('.console-fleet-task-create-dialog-container'),
    ).not.toBeVisible();
  } finally {
    await ctx.close();
    await localHarness.stop();
  }
});

test('does not show the fleet task create link when fleetTaskCreateUrl is not configured', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);
  await expect(page.locator('.console-tab-fleet-task-create-link')).toHaveCount(
    0,
  );
});

test('shows the new issue tab link in the create-task dialog when defaultNameWithOwner is configured', async ({
  page,
}) => {
  const expectedNewIssueUrl =
    'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/new';
  await page.goto(harness.appUrl);

  const newTaskButton = page.locator('.console-task-create-button');
  await expect(newTaskButton).toBeVisible();
  await newTaskButton.click();

  const dialog = page.getByRole('dialog', { name: /create new task/i });
  await expect(dialog).toBeVisible();

  const link = dialog.locator('.console-task-create-dialog-new-issue-link');
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', expectedNewIssueUrl);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noreferrer');
});

test('renames a story option in the GitHub custom field via the rename form', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Stories').click();

  const tdpmRow = page.locator('.console-story-list-row', {
    hasText: 'TDPM Console port',
  });
  await expect(tdpmRow).toBeVisible();

  await tdpmRow.getByRole('button', { name: 'More options' }).click();
  await tdpmRow.getByRole('menuitem', { name: 'Rename' }).click();

  const renameDialog = page.getByRole('dialog', { name: 'Rename story' });
  const input = renameDialog.locator('.console-modal-input');
  await expect(input).toBeVisible();
  await expect(input).toHaveValue('TDPM Console port');

  await input.fill('TDPM Console port v2');
  await renameDialog.getByRole('button', { name: 'Rename' }).click();

  await expect
    .poll(() => harness.renameStoryCalls.length, { timeout: 10000 })
    .toBe(1);
  expect(harness.renameStoryCalls[0].storyOptionId).toBe('1491051e');
  expect(harness.renameStoryCalls[0].newName).toBe('TDPM Console port v2');

  await expect(page.getByRole('dialog', { name: 'Rename story' })).toHaveCount(
    0,
  );
  await expect(
    page.locator('.console-story-list-row', {
      hasText: 'TDPM Console port v2',
    }),
  ).toBeVisible();
});

test('deletes a story option from the GitHub custom field when confirmed via the dialog', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  const initialDeleteStoryCount = harness.deleteStoryCalls.length;
  const initialCloseCount = harness.closeIssueCalls.length;

  await tabByLabel(page, 'Stories').click();

  const tdpmRow = page.locator('.console-story-list-row', {
    hasText: 'TDPM Console port',
  });
  await expect(tdpmRow).toBeVisible();

  await tdpmRow.getByRole('button', { name: 'More options' }).click();
  const deleteButton = tdpmRow.getByRole('menuitem', { name: 'Delete story' });
  await expect(deleteButton).toBeVisible();

  await deleteButton.click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('TDPM Console port');

  await dialog.getByRole('button', { name: 'Keep child tasks' }).click();

  await expect
    .poll(() => harness.deleteStoryCalls.length, { timeout: 10000 })
    .toBe(initialDeleteStoryCount + 1);
  expect(harness.deleteStoryCalls.at(-1)?.storyOptionId).toBe('1491051e');

  await expect
    .poll(() => harness.closeIssueCalls.length, { timeout: 10000 })
    .toBe(initialCloseCount + 1);
  expect(harness.closeIssueCalls.at(-1)).toBe(
    'https://github.com/example/example/issues/1491051e',
  );

  await expect(dialog).toHaveCount(0);
  await expect(
    page.locator('.console-story-list-row', { hasText: 'TDPM Console port' }),
  ).toHaveCount(0);
});

test('shows issue number after resolved title in reference links inside item body', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Workflow Blocker').click();
  await itemRowByText(
    page,
    'Resolve the shared GitHub token rate-limit exhaustion blocker',
  ).click();

  // Wait for comments to render (they collapse the description), then expand description
  await expect(page.locator('.console-comment')).toBeVisible({
    timeout: 10000,
  });
  const descriptionToggle = page.locator('.console-panel-toggle', {
    hasText: 'Description',
  });
  await descriptionToggle.click();

  const referenceNumber = page.locator('.console-markdown-reference-number');
  await expect(referenceNumber).toBeVisible();
  const urlSegments = CONSOLE_E2E_REFERENCE_LINK_URL.split('/');
  const expectedNumber = `#${urlSegments[urlSegments.length - 1]}`;
  await expect(referenceNumber).toHaveText(expectedNumber);
});

test('project timer bar shows remaining time when active and Move to next project when expired', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);
  await expect(page.locator('.console-project-timer-bar')).toHaveCount(0);

  harness.setProjectTimer(1800);
  try {
    await page.reload();
    await expect(page.locator('.console-project-timer-bar')).toBeVisible();
    await expect(page.getByRole('progressbar')).toBeVisible();
    const label = page.locator('.console-project-timer-bar-label');
    const text = await label.textContent();
    expect(text).toMatch(/^\d{2}:\d{2}$/);

    harness.expireProjectTimer();
    await page.reload();
    await expect(page.locator('.console-project-timer-bar-label')).toHaveText(
      'Move to next project',
    );
  } finally {
    harness.clearProjectTimer();
  }
});

test('rare actions toggle is in the bottom row left pair alongside the dangerous actions toggle and expands the depended issue URL input', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Workflow Blocker').click();
  await itemRowByText(
    page,
    'Resolve the shared GitHub token rate-limit exhaustion blocker',
  ).click();

  const rareToggle = page.getByTitle('Rare actions');
  await expect(rareToggle).toBeVisible();

  const dangerToggle = page.locator('.console-op-button', { hasText: '⚠' });
  await expect(dangerToggle).toBeVisible();

  const leftPair = page.locator('.console-op-group-left-pair');
  await expect(leftPair.locator(rareToggle)).toBeVisible();
  await expect(leftPair.locator(dangerToggle)).toBeVisible();

  await rareToggle.click();

  const urlInput = page.getByPlaceholder('Depended issue URL');
  await expect(urlInput).toBeVisible();
});

test('prs agent filter shows counts, hides zero-task agents, narrows the list, and navigation respects the filter', async ({
  page,
}) => {
  await page.goto(harness.appUrl);
  await expect(activeTabLabel(page)).toHaveText('Awaiting Owner');

  const select = page.getByRole('combobox', { name: 'Filter by agent' });
  await expect(select).toBeVisible();

  const nonAllOptions = select.locator('option:not([value=""])');
  await expect(nonAllOptions).toHaveCount(2);
  await expect(nonAllOptions.nth(0)).toHaveText('developer (1)');
  await expect(nonAllOptions.nth(1)).toHaveText('chore (1)');

  await expect(
    itemRowByText(
      page,
      'Serve the committed console UI bundle from serveConsole',
    ),
  ).toBeVisible();
  await expect(
    itemRowByText(page, 'Clean up stale console UI test fixtures'),
  ).toBeVisible();

  await select.selectOption('developer');
  await expect(
    itemRowByText(
      page,
      'Serve the committed console UI bundle from serveConsole',
    ),
  ).toBeVisible();
  await expect(
    itemRowByText(page, 'Clean up stale console UI test fixtures'),
  ).not.toBeVisible({ timeout: 2000 });

  await itemRowByText(
    page,
    'Serve the committed console UI bundle from serveConsole',
  ).click();
  const approveButton = page
    .locator('.console-op-button', { hasText: 'Approve' })
    .first();
  await expect(approveButton).toBeVisible();
  await approveButton.click();

  await expect(activeTabLabel(page)).toHaveText('Awaiting Owner');
  await expect(
    itemRowByText(page, 'Clean up stale console UI test fixtures'),
  ).toBeVisible({ timeout: 8000 });
});

const buildStoryLabeledItem = () => ({
  number: 870,
  title: 'Publish product documentation site story issue',
  url: `https://github.com/${CONSOLE_E2E_REPO_NAME_WITH_OWNER}/issues/870`,
  repo: CONSOLE_E2E_REPO_NAME_WITH_OWNER,
  nameWithOwner: CONSOLE_E2E_REPO_NAME_WITH_OWNER,
  projectItemId: 'PVTI_lADOABCD1234zgTDAG00870',
  itemId: 'PVTI_lADOABCD1234zgTDAG00870',
  isPr: false,
  relatedOpenPullRequestUrls: [],
  story: 'Publish product documentation site',
  status: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: ['story'],
  createdAt: '2026-06-18T00:30:00.000Z',
});

test('shows Delete Story in the danger zone of a story-labeled item detail page, confirms deletion, and closes the panel when no next pending item remains', async ({
  page,
}) => {
  const localHarness = await startConsoleE2eHarness();
  try {
    const listPath = path.join(
      localHarness.consoleDataOutputDir,
      CONSOLE_E2E_PJCODE,
      'todo-by-human',
      'list.json',
    );
    const snapshot = JSON.parse(fs.readFileSync(listPath, 'utf-8')) as {
      items: Record<string, unknown>[];
    };
    snapshot.items.push(buildStoryLabeledItem());
    fs.writeFileSync(listPath, JSON.stringify(snapshot));

    await page.goto(localHarness.appRootUrl);

    await tabByLabel(page, 'Todo by human').click();
    await itemRowByText(
      page,
      'Publish product documentation site story issue',
    ).click();

    const dangerToggle = page.locator('.console-op-button', { hasText: '⚠' });
    await expect(dangerToggle).toBeVisible();
    await dangerToggle.click();

    const deleteStoryButton = page.locator('.console-op-button', {
      hasText: 'Delete Story',
    });
    await expect(deleteStoryButton).toBeVisible();
    await deleteStoryButton.click();

    const dialog = page.getByRole('dialog', { name: 'Confirm story deletion' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Publish product documentation site');

    const previousDeleteCount = localHarness.deleteStoryCalls.length;
    await dialog.getByRole('button', { name: 'Keep child tasks' }).click();

    await expect
      .poll(() => localHarness.deleteStoryCalls.length, { timeout: 10000 })
      .toBe(previousDeleteCount + 1);
    expect(
      localHarness.deleteStoryCalls[localHarness.deleteStoryCalls.length - 1]
        .storyOptionId,
    ).toBe('f7cd5cbc');

    await expect(page.locator('.console-detail')).toHaveCount(0, {
      timeout: 8000,
    });
  } finally {
    await localHarness.stop();
  }
});

test('advances to the next pending item after deleting a story from the detail view when a sibling task exists', async ({
  page,
}) => {
  const localHarness = await startConsoleE2eHarness();
  try {
    const listPath = path.join(
      localHarness.consoleDataOutputDir,
      CONSOLE_E2E_PJCODE,
      'todo-by-human',
      'list.json',
    );
    const snapshot = JSON.parse(fs.readFileSync(listPath, 'utf-8')) as {
      items: Record<string, unknown>[];
    };
    const [siblingItem] = snapshot.items;
    snapshot.items = [buildStoryLabeledItem(), siblingItem];
    fs.writeFileSync(listPath, JSON.stringify(snapshot));

    await page.goto(localHarness.appRootUrl);
    await tabByLabel(page, 'Todo by human').click();
    await itemRowByText(
      page,
      'Publish product documentation site story issue',
    ).click();
    const dangerToggle = page.locator('.console-op-button', { hasText: '⚠' });
    await expect(dangerToggle).toBeVisible();
    await dangerToggle.click();
    const deleteStoryButton = page.locator('.console-op-button', {
      hasText: 'Delete Story',
    });
    await expect(deleteStoryButton).toBeVisible();
    await deleteStoryButton.click();
    const dialog = page.getByRole('dialog', {
      name: 'Confirm story deletion',
    });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Publish product documentation site');
    const previousDeleteCount = localHarness.deleteStoryCalls.length;
    await dialog.getByRole('button', { name: 'Keep child tasks' }).click();
    await expect
      .poll(() => localHarness.deleteStoryCalls.length, { timeout: 10000 })
      .toBe(previousDeleteCount + 1);
    await expect(page.locator('.console-detail')).toContainText(
      siblingItem.title as string,
      { timeout: 8000 },
    );
  } finally {
    await localHarness.stop();
  }
});

test('undo toast appears at the bottom-left corner of the viewport', async ({
  page,
}) => {
  await page.goto(harness.appUrl);

  await tabByLabel(page, 'Awaiting Owner').click();
  await itemRowByText(
    page,
    'Serve the committed console UI bundle from serveConsole',
  ).click();

  const approveButton = page
    .locator('.console-op-button', { hasText: 'Approve' })
    .first();
  await expect(approveButton).toBeVisible();
  await approveButton.click();

  const undoToast = page.locator('.console-undo-toast');
  await expect(undoToast).toBeVisible({ timeout: 8000 });
  await expect(undoToast).toHaveCSS('position', 'fixed');
  await expect(undoToast).toHaveCSS('bottom', '12px');
  await expect(undoToast).toHaveCSS('left', '12px');
});

test('error toast renders with background styling when a merge operation fails', async ({
  page,
}) => {
  let mergeCallCount = 0;
  const failHarness = await startConsoleE2eHarness({
    mergePullRequest: async () => {
      mergeCallCount++;
      if (mergeCallCount === 1) {
        throw new Error('merge failed: simulated error for CSS test');
      }
    },
  });
  try {
    await page.goto(failHarness.appUrl);

    await tabByLabel(page, 'Awaiting Owner').click();
    await itemRowByText(
      page,
      'Serve the committed console UI bundle from serveConsole',
    ).click();

    const approveButton = page
      .locator('.console-op-button', { hasText: 'Approve' })
      .first();
    await expect(approveButton).toBeVisible();
    await approveButton.click();

    const errorToast = page.locator('.console-error-toast');
    await expect(errorToast).toBeVisible({ timeout: 8000 });
    await expect(errorToast).toHaveCSS('background-color', 'rgb(58, 21, 24)');
    await expect(errorToast).toHaveCSS('position', 'fixed');
    await expect(errorToast).toHaveCSS('bottom', '12px');
    await expect(errorToast).toHaveCSS('left', '12px');
    await expect(errorToast).toContainText(
      'merge failed: simulated error for CSS test',
    );

    const retryButton = page.locator('.console-error-toast-retry');
    await expect(retryButton).toBeVisible();
    await retryButton.click();
    await expect(errorToast).not.toBeVisible({ timeout: 5000 });
  } finally {
    await failHarness.stop();
  }
});

test('immediately shows item in Queued tab after moving to Awaiting Workspace without waiting for the polling cycle', async ({
  page,
}) => {
  const queuedPath = `/projects/${CONSOLE_E2E_PJCODE}/queued/list.json`;
  let firstQueuedRequestDone = false;

  await page.route(`**${queuedPath}`, async (route) => {
    if (!firstQueuedRequestDone) {
      firstQueuedRequestDone = true;
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        pjcode: CONSOLE_E2E_PJCODE,
        generatedAt: new Date().toISOString(),
        statusOptions: [],
        agentOptions: [],
        storyOptions: [],
        storyColors: {},
        storyOrder: [],
        items: [
          {
            number: 867,
            title: 'Serve the committed console UI bundle from serveConsole',
            url: CONSOLE_E2E_AWAITING_OWNER_PR_URL,
            repo: 'HiromiShikata/npm-cli-github-issue-tower-defence-management',
            nameWithOwner:
              'HiromiShikata/npm-cli-github-issue-tower-defence-management',
            projectItemId: 'PVTI_lADOABCD1234zgPRS00867',
            itemId: 'PVTI_lADOABCD1234zgPRS00867',
            isPr: true,
            relatedOpenPullRequestUrls: [],
            story: 'TDPM Console port',
            status: 'Awaiting Workspace',
            agent: 'developer',
            nextActionDate: null,
            nextActionHour: null,
            dependedIssueUrls: [],
            labels: ['claude'],
            createdAt: '2026-06-17T23:41:08.000Z',
          },
        ],
      }),
    });
  });

  await page.goto(harness.appUrl);
  await expect(
    itemRowByText(
      page,
      'Serve the committed console UI bundle from serveConsole',
    ),
  ).toBeVisible({ timeout: 5000 });

  const listLevelButton = page
    .locator('.console-list .console-op-button', {
      hasText: 'ok & Awaiting Workspace',
    })
    .first();

  await Promise.all([
    page.waitForResponse(
      (resp) => resp.url().includes(queuedPath) && firstQueuedRequestDone,
      { timeout: 12000 },
    ),
    listLevelButton.click(),
  ]);

  await tabByLabel(page, 'Queued').click();
  await expect(activeTabLabel(page)).toHaveText('Queued');
  await expect(
    itemRowByText(
      page,
      'Serve the committed console UI bundle from serveConsole',
    ),
  ).toBeVisible({ timeout: 3000 });
});

test('offline pending actions panel renders with correct styling when a network error queues an action', async ({
  page,
}) => {
  await page.clock.install();
  await page.goto(harness.appUrl);

  await tabByLabel(page, 'Awaiting Owner').click();
  await itemRowByText(
    page,
    'Serve the committed console UI bundle from serveConsole',
  ).click();

  const approveButton = page
    .locator('.console-op-button', { hasText: 'Approve' })
    .first();
  await expect(approveButton).toBeVisible();

  await page.route('**/api/review', (route) => route.abort('failed'));

  await approveButton.click();
  await page.clock.runFor(6000);

  const offlinePanel = page.locator('.console-offline-panel');
  await expect(offlinePanel).toBeVisible();
  await expect(offlinePanel).toContainText('1 action held');
  const offlineItem = offlinePanel.locator('.console-offline-panel-item-green');
  await expect(offlineItem).toBeVisible();
  await expect(offlineItem).toHaveCSS('border-left-color', 'rgb(46, 160, 67)');
});

test('story select in task detail shows current story pre-selected and fires set_story triage call when selection changes', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Todo by human').click();
  await itemRowByText(
    page,
    'Auto-advance to the next non-empty console tab when one empties',
  ).click();

  await page.getByTitle('Change agent or story').click();

  const storySelect = page.getByRole('combobox', { name: 'Set story' });
  await expect(storySelect).toBeVisible();
  await expect(storySelect).toHaveValue('1491051e');

  await storySelect.selectOption('28415d6c');

  await expect
    .poll(
      () =>
        harness.setStoryCalls.filter((c) => c.storyOptionId === '28415d6c')
          .length,
      { timeout: 10000 },
    )
    .toBe(1);
});

test('story tab task row pulldown moves the task to the chosen story group and fires set_story for that issue', async ({
  page,
}) => {
  const storyHarness = await startConsoleE2eHarness();
  try {
    await page.goto(storyHarness.appRootUrl);
    await tabByLabel(page, 'Stories').click();
    await expect(activeTabLabel(page)).toHaveText('Stories');
    await page.getByRole('switch', { name: 'Archived' }).click();

    const taskTitle =
      'Auto-advance to the next non-empty console tab when one empties';
    const tdpmRow = page.locator('.console-story-list-row', {
      hasText: 'TDPM Console port',
    });
    await tdpmRow.getByRole('button', { name: 'Show tasks' }).click();

    const taskRow = tdpmRow.locator('.console-story-task-row', {
      hasText: taskTitle,
    });
    await expect(taskRow).toHaveCount(1);
    const storySelect = taskRow.getByRole('combobox', { name: 'Set story' });
    await expect(storySelect).toHaveValue('1491051e');

    await storySelect.selectOption('28415d6c');

    await expect
      .poll(() => storyHarness.setStoryCalls, { timeout: 3000 })
      .toEqual([
        {
          issueUrl: `https://github.com/${CONSOLE_E2E_REPO_NAME_WITH_OWNER}/issues/869`,
          storyOptionId: '28415d6c',
        },
      ]);
    await expect(
      tdpmRow.locator('.console-story-task-title', { hasText: taskTitle }),
    ).toHaveCount(0);

    const regularRow = page.locator('.console-story-list-row', {
      hasText: 'regular / workflow improvement',
    });
    await regularRow.getByRole('button', { name: 'Show tasks' }).click();
    await expect(
      regularRow.locator('.console-story-task-title', { hasText: taskTitle }),
    ).toBeVisible();
  } finally {
    await storyHarness.stop();
  }
});

test('shows latest comment expanded and non-latest as preview in summary mode, expands all after show-all', async ({
  page,
}) => {
  const multiCommentHarness = await startConsoleE2eHarness({
    getIssueOrPullRequestComments: async () => [
      {
        id: 1,
        author: 'reviewer',
        body: 'First review comment.\n\nSecond paragraph detail.',
        createdAt: new Date('2026-06-17T06:12:40.000Z'),
      },
      {
        id: 2,
        author: 'HiromiShikata',
        body: 'Acknowledged.',
        createdAt: new Date('2026-06-17T09:00:00.000Z'),
      },
    ],
  });
  try {
    await page.goto(multiCommentHarness.appRootUrl);
    await tabByLabel(page, 'Workflow Blocker').click();
    await itemRowByText(
      page,
      'Resolve the shared GitHub token rate-limit exhaustion blocker',
    ).click();
    await expect(page.locator('.console-comment-body-preview')).toHaveCount(1);
    await expect(
      page.locator('.console-comment-body-preview').first(),
    ).toContainText('First review comment.');
    await expect(page.locator('.console-comment-body-expanded')).toHaveCount(1);
    await expect(page.getByText('Acknowledged.')).toBeVisible();
    await expect(page.getByText('Second paragraph detail.')).not.toBeVisible();
    await page.getByRole('button', { name: 'Show all 2' }).click();
    await expect(page.locator('.console-comment-body-preview')).toHaveCount(0);
    await expect(page.locator('.console-comment-body-expanded')).toHaveCount(2);
    await expect(page.getByText('First review comment.')).toBeVisible();
    await expect(page.getByText('Second paragraph detail.')).toBeVisible();
    await expect(page.getByText('Acknowledged.')).toBeVisible();
  } finally {
    await multiCommentHarness.stop();
  }
});

test('shows and hides task rows when Show tasks and Hide tasks are clicked on a story row', async ({
  page,
}) => {
  await page.goto(
    `${harness.appRootUrl}&shownStoryField=story&shownStoryField=status&shownStoryField=dependedIssueUrl&shownStoryField=nextActionDate&shownStoryField=nextActionHour&shownStoryField=agent`,
  );

  await tabByLabel(page, 'Stories').click();
  await expect(activeTabLabel(page)).toHaveText('Stories');

  const tdpmRow = page.locator('.console-story-list-row', {
    hasText: 'TDPM Console port',
  });

  await expect(tdpmRow.locator('.console-story-task-row')).toHaveCount(0);

  await tdpmRow.getByRole('button', { name: 'Show tasks' }).click();

  await expect(
    tdpmRow.locator('.console-story-task-title', {
      hasText: 'Serve the committed console UI bundle from serveConsole',
    }),
  ).toBeVisible();
  await expect(
    tdpmRow.locator('.console-story-task-title', {
      hasText:
        'Auto-advance to the next non-empty console tab when one empties',
    }),
  ).toBeVisible();

  const pr867Row = tdpmRow.locator('.console-story-task-row').first();
  await expect(
    pr867Row.getByLabel('Set agent').locator('option:checked'),
  ).toHaveText('developer');
  await expect(pr867Row.getByLabel('Set next action date')).toHaveValue(
    '2026-06-20',
  );
  await expect(pr867Row.getByLabel('Set next action hour')).toHaveValue('9');
  await expect(pr867Row.getByLabel('Set depended issue URL')).toHaveValue(
    'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/845',
  );

  const titleTextAlign = await pr867Row
    .locator('.console-story-task-title')
    .evaluate((el) => window.getComputedStyle(el).textAlign);
  expect(titleTextAlign).toBe('left');

  await tdpmRow.getByRole('button', { name: 'Hide tasks' }).click();

  await expect(tdpmRow.locator('.console-story-task-row')).toHaveCount(0);
});

test('toggles the story task list via the story-name badge button identically to the chevron, with no external navigation, and opens a task detail from its title', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Stories').click();
  await expect(activeTabLabel(page)).toHaveText('Stories');

  const tdpmRow = page.locator('.console-story-list-row', {
    hasText: 'TDPM Console port',
  });
  const badgeButton = tdpmRow.locator('.console-story-name-toggle');

  await expect(tdpmRow.locator('.console-story-task-row')).toHaveCount(0);

  const urlBeforeBadgeExpand = page.url();
  const pagesBeforeBadgeExpand = page.context().pages().length;
  const popupOnBadgeExpand = page
    .waitForEvent('popup', { timeout: 500 })
    .catch(() => null);
  await badgeButton.click();
  expect(await popupOnBadgeExpand).toBeNull();
  expect(page.context().pages().length).toBe(pagesBeforeBadgeExpand);
  expect(page.url()).toBe(urlBeforeBadgeExpand);

  await expect(tdpmRow.locator('.console-story-task-list')).toBeVisible();
  await expect(tdpmRow.locator('.console-story-task-row')).toHaveCount(2);
  const taskListMarkupViaBadge = await tdpmRow
    .locator('.console-story-task-list')
    .innerHTML();

  await badgeButton.click();
  await expect(tdpmRow.locator('.console-story-task-row')).toHaveCount(0);

  await tdpmRow.getByRole('button', { name: 'Show tasks' }).click();
  await expect(tdpmRow.locator('.console-story-task-row')).toHaveCount(2);
  const taskListMarkupViaChevron = await tdpmRow
    .locator('.console-story-task-list')
    .innerHTML();
  expect(taskListMarkupViaChevron).toBe(taskListMarkupViaBadge);

  const pagesBeforeTaskTitleOpen = page.context().pages().length;
  const popupOnTaskTitleOpen = page
    .waitForEvent('popup', { timeout: 500 })
    .catch(() => null);
  await tdpmRow
    .locator('.console-story-task-title', {
      hasText: 'Serve the committed console UI bundle from serveConsole',
    })
    .click();
  expect(await popupOnTaskTitleOpen).toBeNull();
  expect(page.context().pages().length).toBe(pagesBeforeTaskTitleOpen);

  await expect(page.locator('.console-detail-title-text')).toContainText(
    'Serve the committed console UI bundle from serveConsole',
  );
});

test.describe('expanded comment body renders github images through the image proxy', () => {
  let commentHarness: ConsoleE2eHarness;

  test.beforeAll(async () => {
    commentHarness = await startConsoleE2eHarness({
      getIssueOrPullRequestComments: async () => [
        {
          id: 1,
          author: 'HiromiShikata',
          body: '![Screenshot](https://github.com/user-attachments/assets/test-e2e-proxy-fixture)',
          createdAt: new Date('2026-09-06T12:00:00.000Z'),
        },
      ],
    });
  });

  test.afterAll(async () => {
    if (commentHarness !== undefined) {
      await commentHarness.stop();
    }
  });

  test('clicking a comment expands console-comment-body-expanded and rewrites github image src through the api/img proxy', async ({
    page,
  }) => {
    await page.goto(commentHarness.appRootUrl);
    await tabByLabel(page, 'Workflow Blocker').click();
    await itemRowByText(
      page,
      'Resolve the shared GitHub token rate-limit exhaustion blocker',
    ).click();
    await expect(page.locator('.console-comment')).toBeVisible();
    await page.locator('.console-comment').click();
    await expect(page.locator('.console-comment-body-expanded')).toBeVisible();
    const img = page.locator('.console-comment-body-expanded img');
    const src = await img.getAttribute('src');
    expect(src).toMatch(/^\/api\/img\?url=/);
    expect(src).toContain(
      encodeURIComponent(
        'https://github.com/user-attachments/assets/test-e2e-proxy-fixture',
      ),
    );
  });

  test('clicking inside expanded comment body does not collapse the comment', async ({
    page,
  }) => {
    await page.goto(commentHarness.appRootUrl);
    await tabByLabel(page, 'Workflow Blocker').click();
    await itemRowByText(
      page,
      'Resolve the shared GitHub token rate-limit exhaustion blocker',
    ).click();
    await expect(page.locator('.console-comment-body-expanded')).toBeVisible();
    await page.locator('.console-comment-body-expanded').click();
    await expect(page.locator('.console-comment-body-expanded')).toBeVisible();
  });
});

test('max settings button is always visible and cross-project settings modal lists all configured projects', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  const maxSettingsButton = page.getByRole('button', {
    name: 'Open max settings',
  });
  await expect(maxSettingsButton).toBeVisible();

  await maxSettingsButton.click();

  const modal = page.getByRole('dialog', { name: 'Max settings' });
  await expect(modal).toBeVisible();

  const acmeInput = page.getByLabel(
    `Maximum preparing issues count for ${CONSOLE_E2E_PJCODE}`,
  );
  await expect(acmeInput).toBeVisible();

  await acmeInput.fill('5');

  const createLink = modal.getByRole('link', {
    name: `Create task in ${CONSOLE_E2E_PJCODE}`,
  });
  await expect(createLink).toBeVisible();
  await expect(createLink).toHaveAttribute(
    'href',
    `https://github.com/${CONSOLE_E2E_REPO_NAME_WITH_OWNER}/issues/new`,
  );
  await expect(createLink).toHaveAttribute('target', '_blank');

  const saveButton = page.getByLabel('Save max settings');
  await expect(saveButton).toBeEnabled();
});

test('Create new task dialog is scrollable in landscape orientation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 667, height: 375 });
  await page.goto(harness.appUrl);

  await page.getByRole('button', { name: 'Create new task' }).click();

  const { scrollHeight, clientHeight } = await page
    .locator('.console-task-create-dialog')
    .evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
  expect(scrollHeight).toBeGreaterThan(clientHeight);

  const body = await page
    .locator('.console-task-create-dialog-body')
    .evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
  expect(body.scrollHeight).toBe(body.clientHeight);
});

test('Settings dialog minutes input is not clipped at desktop viewport width', async ({
  page,
}) => {
  await page.goto(harness.appUrl);

  await page.getByRole('button', { name: 'Settings', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toBeVisible();

  const minutesInput = dialog.locator(`#timer-minutes-${CONSOLE_E2E_PJCODE}`);
  await expect(minutesInput).toBeVisible();

  const { scrollWidth, clientWidth } = await minutesInput.evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
});

test('in timer mode, automatically navigates away from a project with zero prs and zero todo-by-human items', async ({
  page,
}) => {
  const timerSettings = JSON.stringify({
    timerMode: true,
    projectMinutes: {
      [CONSOLE_E2E_PJCODE]: 30,
      [CONSOLE_E2E_SECOND_PJCODE]: 30,
    },
  });
  await page.addInitScript((settings) => {
    localStorage.setItem('tdpm-timer-settings', settings);
  }, timerSettings);
  await page.route('**/api/projects', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      status: response.status(),
      contentType: 'application/json',
      body: JSON.stringify({
        ...(await response.json()),
        actionableCounts: {
          todoByHumanCounts: {
            [CONSOLE_E2E_PJCODE]: 1,
            [CONSOLE_E2E_SECOND_PJCODE]: 0,
          },
          awaitingOwnerCounts: {
            [CONSOLE_E2E_PJCODE]: 0,
            [CONSOLE_E2E_SECOND_PJCODE]: 0,
          },
        },
      }),
    });
  });

  await page.goto(
    `${harness.baseUrl}/projects/${CONSOLE_E2E_SECOND_PJCODE}?k=${CONSOLE_E2E_TOKEN}`,
  );

  await expect(page.locator('.console-tab-pjname-button')).toContainText(
    CONSOLE_E2E_PJCODE,
  );
  expect(page.url()).toContain(`/projects/${CONSOLE_E2E_PJCODE}`);
});

test('renames the issue title when the user clicks Edit, types a new title, and saves', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Todo by human').click();
  await itemRowByText(
    page,
    'Auto-advance to the next non-empty console tab when one empties',
  ).click();

  const editButton = page.locator('.console-detail-title-edit');
  await expect(editButton).toBeVisible();

  await editButton.click();

  const input = page.locator('.console-detail-title-input');
  await expect(input).toBeVisible();

  await input.fill('Updated task title');
  await page.locator('.console-detail-title-save').click();

  await expect
    .poll(
      () =>
        harness.renameIssueCalls.some((c) =>
          c.issueUrl.includes('/issues/869'),
        ),
      { timeout: 10000 },
    )
    .toBe(true);

  const call = harness.renameIssueCalls.find((c) =>
    c.issueUrl.includes('/issues/869'),
  );
  expect(call?.newTitle).toBe('Updated task title');

  await expect(input).not.toBeVisible();
  const titleText = page.locator('.console-detail-title-text');
  await expect(titleText).toContainText('Updated task title');
});

test('toggles a body checkbox and persists the change through updateIssueBody', async ({
  page,
}) => {
  await page.goto(harness.appRootUrl);

  await tabByLabel(page, 'Todo by human').click();
  await itemRowByText(
    page,
    'Auto-advance to the next non-empty console tab when one empties',
  ).click();

  await expect(page.locator('.console-comment')).toBeVisible({
    timeout: 10000,
  });
  await page
    .locator('.console-panel-toggle', { hasText: 'Description' })
    .click();

  const checkbox = page.locator(
    '.console-detail-body input[type="checkbox"][data-checkbox-index="0"]',
  );
  await expect(checkbox).toBeVisible();
  await checkbox.click();
  await expect(checkbox).toBeChecked();

  await expect
    .poll(
      () =>
        harness.updateIssueBodyCalls.some(
          (c) =>
            c.issueUrl.includes('/issues/869') &&
            c.newBody.includes('- [x] Alpha'),
        ),
      { timeout: 10000 },
    )
    .toBe(true);
});

test('toggles a comment checkbox and persists the change through updateIssueCommentBody', async ({
  page,
}) => {
  const checkboxCommentHarness = await startConsoleE2eHarness({
    getIssueOrPullRequestComments: async () => [
      {
        id: 501,
        author: 'HiromiShikata',
        body: '- [ ] Review done',
        createdAt: new Date('2026-06-17T06:12:40.000Z'),
      },
    ],
  });
  try {
    await page.goto(checkboxCommentHarness.appRootUrl);
    await tabByLabel(page, 'Workflow Blocker').click();
    await itemRowByText(
      page,
      'Resolve the shared GitHub token rate-limit exhaustion blocker',
    ).click();

    const checkbox = page.locator(
      '.console-comment-body-expanded input[type="checkbox"][data-checkbox-index="0"]',
    );
    await expect(checkbox).toBeVisible();
    await checkbox.click();
    await expect(checkbox).toBeChecked();

    await expect
      .poll(
        () =>
          checkboxCommentHarness.updateIssueCommentBodyCalls.some(
            (c) =>
              c.commentId === 501 && c.newBody.includes('- [x] Review done'),
          ),
        { timeout: 10000 },
      )
      .toBe(true);
  } finally {
    await checkboxCommentHarness.stop();
  }
});

test('creates a workflow improvement issue from a comment when the + button is clicked', async ({
  browser,
}) => {
  const fleetUrl = 'https://github.com/HiromiShikata/secretary/issues/new';
  const localHarness = await startConsoleE2eHarness({
    fleetTaskCreateUrl: fleetUrl,
  });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    await page.goto(localHarness.appRootUrl);

    await tabByLabel(page, 'Workflow Blocker').click();
    await itemRowByText(
      page,
      'Resolve the shared GitHub token rate-limit exhaustion blocker',
    ).click();

    const createBtn = page
      .locator('.console-comment-create-workflow-issue')
      .first();
    await expect(createBtn).toBeVisible();

    const initialCreateCount = localHarness.createIssueCalls.length;
    await createBtn.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog
      .getByRole('textbox', { name: 'Title' })
      .fill('New workflow improvement task');
    await dialog.getByRole('button', { name: 'Create' }).click();

    await expect
      .poll(() => localHarness.createIssueCalls.length, { timeout: 10000 })
      .toBe(initialCreateCount + 1);

    const call = localHarness.createIssueCalls.at(-1);
    expect(call?.org).toBe('HiromiShikata');
    expect(call?.repo).toBe('secretary');
    expect(call?.body).toContain(
      'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/720',
    );
    expect(call?.body).toContain(
      'Resolve the shared GitHub token rate-limit exhaustion blocker',
    );
    expect(call?.body).toContain('> Console E2E fixture comment.');
  } finally {
    await ctx.close();
    await localHarness.stop();
  }
});

test('active tab label inherits white color and has blue background from active-state CSS', async ({
  page,
}) => {
  await page.goto(harness.appUrl);

  const activeTab = page.locator('.console-tab[data-active="true"]');
  await expect(activeTab).toBeVisible();

  await expect(
    page.locator('.console-tab[data-active="true"] .console-tab-label'),
  ).toHaveCSS('color', 'rgb(230, 237, 243)');
  await expect(activeTab).toHaveCSS(
    'background-color',
    'rgba(47, 129, 247, 0.15)',
  );
});

test('in timer mode, automatically opens the first pending item when navigating to a project', async ({
  page,
}) => {
  const timerSettings = JSON.stringify({
    timerMode: true,
    projectMinutes: {
      [CONSOLE_E2E_PJCODE]: 30,
      [CONSOLE_E2E_SECOND_PJCODE]: 30,
    },
  });
  await page.addInitScript((settings) => {
    localStorage.setItem('tdpm-timer-settings', settings);
  }, timerSettings);

  await page.goto(
    `${harness.baseUrl}/projects/${CONSOLE_E2E_PJCODE}/prs?k=${CONSOLE_E2E_TOKEN}`,
  );

  await expect(page.locator('.console-detail-title')).toBeVisible();
});

test.describe('story task create with server failure', () => {
  let failHarness: ConsoleE2eHarness;

  test.beforeAll(async () => {
    failHarness = await startConsoleE2eHarness({
      createNewIssueError: new Error('simulated server error'),
    });
  });

  test.afterAll(async () => {
    if (failHarness !== undefined) {
      await failHarness.stop();
    }
  });

  test('shows Edit button on story task create failure and opens pre-filled IssueCreateModalDialog', async ({
    page,
  }) => {
    await page.goto(failHarness.appRootUrl);

    await tabByLabel(page, 'Stories').click();

    const tdpmRow = page.locator('.console-story-list-row', {
      hasText: 'TDPM Console port',
    });
    await tdpmRow
      .locator('.console-op-button', { hasText: 'Add task' })
      .click();

    const addTaskDialog = page.getByRole('dialog', {
      name: /Add task to TDPM Console port/,
    });
    await addTaskDialog.locator('.console-modal-input').fill('My draft task');
    await addTaskDialog.getByRole('button', { name: 'Create' }).click();

    // Every create fails without a created issue, and the listing finds nothing.
    // The server recreates once, the recreate also fails, and each automatic
    // retry with the same key is unconfirmed. The dialog then shows the
    // unconfirmed notice, because the listing itself did not fail.
    const unconfirmedNotice = addTaskDialog.getByRole('alert');
    await expect(unconfirmedNotice).toHaveText(
      /The task creation could not be confirmed; it may already exist on the board\./,
      { timeout: 10000 },
    );

    const editButton = addTaskDialog.getByRole('button', { name: 'Edit' });
    await expect(editButton).toBeVisible({ timeout: 10000 });
    await editButton.click();

    const fullDialog = page.getByRole('dialog', { name: /create new task/i });
    await expect(fullDialog).toBeVisible();
    await expect(
      fullDialog.getByRole('textbox', { name: /title/i }),
    ).toHaveValue('My draft task');
    await expect(
      fullDialog.getByRole('button', {
        name: /TDPM Console port/,
        pressed: true,
      }),
    ).toBeVisible();
  });
});

test('phone viewport keeps each story tab task row inside the screen width with its title and Set story select visible', async ({
  browser,
}) => {
  const phoneContext = await browser.newContext({
    viewport: { width: 412, height: 915 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await phoneContext.newPage();
  try {
    await page.goto(harness.appRootUrl);
    await tabByLabel(page, 'Stories').click();
    await expect(activeTabLabel(page)).toHaveText('Stories');

    const tdpmRow = page.locator('.console-story-list-row', {
      hasText: 'TDPM Console port',
    });
    await tdpmRow.getByRole('button', { name: 'Show tasks' }).click();

    const taskRows = tdpmRow.locator('.console-story-task-row');
    await expect(taskRows.first()).toBeVisible();
    const taskRowCount = await taskRows.count();
    expect(taskRowCount).toBeGreaterThan(0);

    const documentOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(documentOverflow.scrollWidth).toBeLessThanOrEqual(
      documentOverflow.clientWidth,
    );

    for (let index = 0; index < taskRowCount; index += 1) {
      const taskRow = taskRows.nth(index);
      const rowOverflow = await taskRow.evaluate((element) => ({
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
      }));
      expect(rowOverflow.scrollWidth).toBeLessThanOrEqual(
        rowOverflow.clientWidth,
      );

      const titleBox = await taskRow
        .locator('.console-story-task-title')
        .first()
        .boundingBox();
      expect(titleBox?.width ?? 0).toBeGreaterThanOrEqual(100);

      const rowBox = await taskRow.boundingBox();
      const selectBox = await taskRow
        .getByRole('combobox', { name: 'Set story' })
        .boundingBox();
      expect(rowBox).not.toBeNull();
      expect(selectBox).not.toBeNull();
      if (rowBox === null || selectBox === null) {
        throw new Error('task row or Set story select has no bounding box');
      }
      expect(selectBox.x).toBeGreaterThanOrEqual(rowBox.x);
      expect(selectBox.y).toBeGreaterThanOrEqual(rowBox.y);
      expect(selectBox.x + selectBox.width).toBeLessThanOrEqual(
        rowBox.x + rowBox.width,
      );
      expect(selectBox.y + selectBox.height).toBeLessThanOrEqual(
        rowBox.y + rowBox.height,
      );
    }
  } finally {
    await phoneContext.close();
  }
});

test('phone viewport keeps the Archived, Hide triggered and Hide empty switches and their labels inside the screen width', async ({
  browser,
}) => {
  const phoneWidth = 412;
  const phoneContext = await browser.newContext({
    viewport: { width: phoneWidth, height: 915 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await phoneContext.newPage();
  try {
    await page.goto(harness.appRootUrl);
    await tabByLabel(page, 'Stories').click();
    await expect(activeTabLabel(page)).toHaveText('Stories');

    const toggleLabels = ['Archived', 'Hide triggered', 'Hide empty'] as const;

    for (const label of toggleLabels) {
      const toggleSwitch = page.getByRole('switch', {
        name: label,
        exact: true,
      });
      const toggleLabel = page.getByText(label, { exact: true });
      await expect(toggleSwitch).toBeVisible();
      await expect(toggleLabel).toBeVisible();

      const switchBox = await toggleSwitch.boundingBox();
      const labelBox = await toggleLabel.boundingBox();
      expect(switchBox).not.toBeNull();
      expect(labelBox).not.toBeNull();
      if (switchBox === null || labelBox === null) {
        throw new Error(`${label} switch or label has no bounding box`);
      }
      expect(switchBox.x).toBeGreaterThanOrEqual(0);
      expect(switchBox.x + switchBox.width).toBeLessThanOrEqual(phoneWidth);
      expect(labelBox.x).toBeGreaterThanOrEqual(0);
      expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(phoneWidth);
    }
  } finally {
    await phoneContext.close();
  }
});

test('story tab task row shows the title on its own line, then trigger fields, agent, story and status, and Display items hides each control on its own', async ({
  page,
}) => {
  const rowHarness = await startConsoleE2eHarness();
  try {
    await page.goto(rowHarness.appRootUrl);
    await tabByLabel(page, 'Stories').click();
    await expect(activeTabLabel(page)).toHaveText('Stories');
    await page.getByRole('switch', { name: 'Archived' }).click();

    const taskTitle =
      'Auto-advance to the next non-empty console tab when one empties';
    const tdpmRow = page.locator('.console-story-list-row', {
      hasText: 'TDPM Console port',
    });
    await tdpmRow.getByRole('button', { name: 'Show tasks' }).click();

    const taskRow = tdpmRow.locator('.console-story-task-row', {
      hasText: taskTitle,
    });
    await expect(taskRow).toHaveCount(1);

    const titleBox = await taskRow
      .locator('.console-story-task-title')
      .boundingBox();
    const opsBox = await taskRow
      .locator('.console-story-task-ops')
      .boundingBox();
    if (titleBox === null || opsBox === null) {
      throw new Error('task title or operation area has no bounding box');
    }
    expect(opsBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);

    const displayItems = page.getByRole('group', { name: 'Display items' });
    await expect(displayItems.locator('label')).toHaveText([
      'Story',
      'Status',
      'Depended Issue URL',
      'Next Action Date',
      'Next Action Hour',
      'Agent',
    ]);
    for (const checkbox of ['Story', 'Status']) {
      await expect(
        displayItems.getByRole('checkbox', { name: checkbox }),
      ).toBeChecked();
    }
    for (const checkbox of [
      'Depended Issue URL',
      'Next Action Date',
      'Next Action Hour',
      'Agent',
    ]) {
      await expect(
        displayItems.getByRole('checkbox', { name: checkbox }),
      ).not.toBeChecked();
      await displayItems.getByRole('checkbox', { name: checkbox }).check();
    }

    const controlLabels = await taskRow
      .locator('.console-story-task-ops')
      .locator('input, select')
      .evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('aria-label')),
      );
    expect(controlLabels).toEqual([
      'Set depended issue URL',
      'Set next action date',
      'Set next action hour',
      'Set agent',
      'Set story',
      'Set status',
    ]);

    const agentSelect = taskRow.getByRole('combobox', { name: 'Set agent' });
    const currentAgent = await agentSelect.inputValue();
    const nextAgent = currentAgent === 'agt00002' ? 'agt00001' : 'agt00002';
    await agentSelect.selectOption(nextAgent);
    await expect(agentSelect).toHaveValue(nextAgent);
    await expect
      .poll(() => rowHarness.setAgentCalls.at(-1)?.agentOptionId, {
        timeout: 3000,
      })
      .toBe(nextAgent);

    const statusSelect = taskRow.getByRole('combobox', { name: 'Set status' });
    const currentStatus = await statusSelect.inputValue();
    const nextStatus = currentStatus === 'c2d278b2' ? 'e9931e57' : 'c2d278b2';
    await statusSelect.selectOption(nextStatus);
    await expect(statusSelect).toHaveValue(nextStatus);

    const hiddenFieldCases = [
      {
        checkbox: 'Agent',
        param: 'agent',
        controls: ['Set agent'],
      },
      {
        checkbox: 'Status',
        param: 'status',
        controls: ['Set status'],
      },
      {
        checkbox: 'Story',
        param: 'story',
        controls: ['Set story'],
      },
      {
        checkbox: 'Depended Issue URL',
        param: 'dependedIssueUrl',
        controls: ['Set depended issue URL'],
      },
      {
        checkbox: 'Next Action Date',
        param: 'nextActionDate',
        controls: ['Set next action date'],
      },
      {
        checkbox: 'Next Action Hour',
        param: 'nextActionHour',
        controls: ['Set next action hour'],
      },
    ];
    for (const { checkbox, param, controls } of hiddenFieldCases) {
      await displayItems.getByRole('checkbox', { name: checkbox }).uncheck();
      await expect(page).not.toHaveURL(new RegExp(`shownStoryField=${param}`));
      for (const label of controls) {
        await expect(taskRow.locator(`[aria-label="${label}"]`)).toHaveCount(0);
      }
      await expect(taskRow.locator('.console-story-task-title')).toBeVisible();
      await expect(taskRow.locator('.console-story-task-title')).toHaveText(
        taskTitle,
      );

      await displayItems.getByRole('checkbox', { name: checkbox }).check();
      await expect(page).toHaveURL(new RegExp(`shownStoryField=${param}`));
      for (const label of controls) {
        await expect(taskRow.locator(`[aria-label="${label}"]`)).toHaveCount(1);
      }
    }

    await expect(
      taskRow.getByRole('combobox', { name: 'Set agent' }),
    ).toHaveValue(nextAgent);
    await expect(
      taskRow.getByRole('combobox', { name: 'Set status' }),
    ).toHaveValue(nextStatus);

    await taskRow
      .getByRole('combobox', { name: 'Set story' })
      .selectOption('28415d6c');
    await expect
      .poll(() => rowHarness.setStoryCalls, { timeout: 3000 })
      .toEqual([
        {
          issueUrl: `https://github.com/${CONSOLE_E2E_REPO_NAME_WITH_OWNER}/issues/869`,
          storyOptionId: '28415d6c',
        },
      ]);
    await expect(
      tdpmRow.locator('.console-story-task-title', { hasText: taskTitle }),
    ).toHaveCount(0);
  } finally {
    await rowHarness.stop();
  }
});
