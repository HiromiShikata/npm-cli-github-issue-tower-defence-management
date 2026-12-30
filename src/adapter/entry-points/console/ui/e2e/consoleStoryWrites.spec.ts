import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { TODO_STATUS_NAME } from '../../../../../domain/entities/WorkflowStatus';
import {
  buildConsoleE2eExtraGithubIssue,
  CONSOLE_E2E_MANAGER,
  CONSOLE_E2E_PJCODE,
  CONSOLE_E2E_REPO_NAME_WITH_OWNER,
  CONSOLE_E2E_TAB_ITEMS,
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

const tabByLabel = (page: Page, label: string) =>
  page.locator('.console-tab', { hasText: label });

const itemRowByText = (page: Page, text: string) =>
  page.locator('.console-item-row', { hasText: text });

test('creates a new story when the add-story button and form are used', async ({
  page,
}) => {
  await page.clock.install();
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
  await page.clock.runFor(6000);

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
  await page.clock.install();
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
  await page.clock.runFor(6000);

  await expect
    .poll(() => harness.storyColorCalls.length, { timeout: 10000 })
    .toBe(1);
  expect(harness.storyColorCalls[0].storyOptionId).toBe('1491051e');
  expect(harness.storyColorCalls[0].newColor).toBe('GREEN');

  await expect(page.locator('.console-story-color-palette')).toHaveCount(0);
});

test('renames a story option in the GitHub custom field via the rename form', async ({
  page,
}) => {
  await page.clock.install();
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
  await page.clock.runFor(6000);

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
  await page.clock.install();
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
  await page.clock.runFor(6000);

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

    await page.clock.install();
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
    await page.clock.runFor(6000);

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
  const [siblingFixture] = CONSOLE_E2E_TAB_ITEMS['todo-by-human'];
  const localHarness = await startConsoleE2eHarness({
    extraGithubIssues: [
      buildConsoleE2eExtraGithubIssue({
        url: siblingFixture.url,
        itemId: siblingFixture.projectItemId,
        title: siblingFixture.title,
        status: TODO_STATUS_NAME,
        story: siblingFixture.story,
        assignees: [CONSOLE_E2E_MANAGER],
      }),
    ],
  });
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

    await page.clock.install();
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
    await page.clock.runFor(6000);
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
