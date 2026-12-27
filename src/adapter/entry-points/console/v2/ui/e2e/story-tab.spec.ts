import { expect, type Locator, type Page, test } from '@playwright/test';

const openV2Stories = async (page: Page) => {
  await page.goto('/v2/icon.svg');
  await page.evaluate(() => localStorage.setItem('tdpm-console-version', 'v2'));
  await page.goto('/v2/projects/acme/stories');
};

const seedStoryTab = async (page: Page) => {
  await openV2Stories(page);
  await page.evaluate(async () => {
    const request = indexedDB.open('tdpm-console-v2');
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction(
      ['projects', 'stories', 'projectItems'],
      'readwrite',
    );
    transaction.objectStore('projects').put({
      pjcode: 'acme',
      name: 'Acme project',
      githubProjectUrl: 'https://github.com/example/acme',
      nameWithOwner: 'example/acme',
      statusOptions: [
        { name: 'Todo', color: 'BLUE' },
        { name: 'In Progress', color: 'YELLOW' },
        { name: 'Done', color: 'GREEN' },
      ],
      agentOptions: [
        { agentOptionId: 'agent-a', name: 'Agent A', color: 'BLUE' },
        { agentOptionId: 'agent-b', name: 'Agent B', color: 'GREEN' },
      ],
    });
    transaction.objectStore('stories').put({
      pjcode: 'acme',
      storyOptionId: 'story-a',
      name: 'Planning',
      color: 'BLUE',
      description: 'Release planning',
      order: 1,
    });
    transaction.objectStore('stories').put({
      pjcode: 'acme',
      storyOptionId: 'story-triggered',
      name: 'Triggered',
      color: 'RED',
      description: 'Triggered work',
      order: 2,
    });
    transaction.objectStore('stories').put({
      pjcode: 'acme',
      storyOptionId: 'story-empty',
      name: 'Empty',
      color: 'GREEN',
      description: '',
      order: 3,
    });
    transaction.objectStore('stories').put({
      pjcode: 'acme',
      storyOptionId: 'story-archived',
      name: 'Archived',
      color: 'GRAY',
      description: 'Archived work',
      order: 4,
    });
    transaction.objectStore('projectItems').put({
      pjcode: 'acme',
      projectItemId: 'item-1',
      kind: 'Issue',
      number: 1,
      title: 'Release checklist',
      status: 'Todo',
      storyOptionId: 'story-a',
      agent: null,
      nextActionDate: null,
      nextActionHour: null,
      updatedAt: new Date('2026-12-24T00:00:00Z').toISOString(),
      isClosed: false,
      assigneeLogins: [],
      dependedIssueUrls: [],
      statusLabelTargetStatus: null,
      hasStatusLabelMismatch: false,
    });
    transaction.objectStore('projectItems').put({
      pjcode: 'acme',
      projectItemId: 'item-triggered',
      kind: 'Issue',
      number: 2,
      title: 'Triggered checklist',
      status: 'In Progress',
      storyOptionId: 'story-triggered',
      agent: null,
      nextActionDate: null,
      nextActionHour: null,
      updatedAt: new Date('2026-12-24T00:00:00Z').toISOString(),
      isClosed: false,
      assigneeLogins: [],
      dependedIssueUrls: ['https://github.com/example/acme/issues/7'],
      statusLabelTargetStatus: null,
      hasStatusLabelMismatch: false,
    });
    transaction.objectStore('projectItems').put({
      pjcode: 'acme',
      projectItemId: 'item-done',
      kind: 'Issue',
      number: 4,
      title: 'Done checklist',
      status: 'Done',
      storyOptionId: 'story-a',
      agent: null,
      nextActionDate: null,
      nextActionHour: null,
      updatedAt: new Date('2026-12-24T00:00:00Z').toISOString(),
      isClosed: false,
      assigneeLogins: [],
      dependedIssueUrls: [],
      statusLabelTargetStatus: null,
      hasStatusLabelMismatch: false,
    });
    transaction.objectStore('projectItems').put({
      pjcode: 'acme',
      projectItemId: 'item-archived',
      kind: 'Issue',
      number: 3,
      title: 'Archived checklist',
      status: 'Todo',
      storyOptionId: 'story-archived',
      agent: null,
      nextActionDate: null,
      nextActionHour: null,
      updatedAt: new Date('2026-12-24T00:00:00Z').toISOString(),
      isClosed: false,
      assigneeLogins: [],
      dependedIssueUrls: [],
      statusLabelTargetStatus: null,
      hasStatusLabelMismatch: false,
    });
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  });
  await page.reload();
  await expect(page.getByText('Planning', { exact: true })).toBeVisible();
};

const armRedrawMeasurement = async (control: Locator) => {
  await control.evaluate((element) => {
    document.documentElement.dataset.storyTabChangeAt = '';
    document.documentElement.dataset.storyTabMutationAt = '';
    element.addEventListener(
      'change',
      () => {
        document.documentElement.dataset.storyTabChangeAt = String(
          performance.now(),
        );
      },
      { once: true },
    );
    const observer = new MutationObserver(() => {
      const changeAt = document.documentElement.dataset.storyTabChangeAt;
      if (changeAt !== '') {
        document.documentElement.dataset.storyTabMutationAt = String(
          performance.now(),
        );
        observer.disconnect();
      }
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
  });
};

const expectRedrawWithin50Milliseconds = async (page: Page) => {
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.dataset.storyTabMutationAt),
    )
    .not.toBe('');
  const elapsed = await page.evaluate(
    () =>
      Number(document.documentElement.dataset.storyTabMutationAt) -
      Number(document.documentElement.dataset.storyTabChangeAt),
  );
  expect(elapsed).toBeLessThanOrEqual(50);
};

type PendingOperationRecord = {
  kind: string;
  valueJson: string;
  value: Record<string, unknown>;
};

const isPendingOperationRecord = (
  operation: unknown,
): operation is PendingOperationRecord =>
  typeof operation === 'object' &&
  operation !== null &&
  'kind' in operation &&
  typeof operation.kind === 'string' &&
  'value' in operation;

const readPendingOperations = async (page: Page) =>
  page.evaluate(async () => {
    const request = indexedDB.open('tdpm-console-v2');
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const rows = await new Promise<{ kind: string; valueJson: string }[]>(
      (resolve, reject) => {
        const transaction = database.transaction(
          'pendingOperations',
          'readonly',
        );
        const request = transaction.objectStore('pendingOperations').getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      },
    );
    database.close();
    return rows.map((row) => {
      const value: Record<string, unknown> = JSON.parse(row.valueJson);
      delete value.kind;
      return { ...row, value };
    });
  });

const readPendingOperationsByKind = async (page: Page, kind: string) =>
  (await readPendingOperations(page)).filter(
    (operation) =>
      isPendingOperationRecord(operation) && operation.kind === kind,
  );

test('walks the V1 stories flow and records every task change within 50 ms', async ({
  page,
}) => {
  await seedStoryTab(page);
  await expect(page.getByText('Tasks 2 / 4')).toBeVisible();
  await expect(page.getByText('Stories 3 / 4')).toBeVisible();

  const statusGroup = page.getByRole('group', { name: 'Status' });
  await expect(statusGroup.getByLabel('Todo')).toBeChecked();
  await expect(statusGroup.getByLabel('In Progress')).toBeChecked();
  await expect(statusGroup.getByLabel('Done')).not.toBeChecked();

  await page.getByLabel('ストーリーとタスクを検索').fill('checklist');
  await expect(
    page.getByText('Release checklist', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: '検索をクリア' }).click();
  await expect(
    page.getByText('Release checklist', { exact: true }),
  ).not.toBeVisible();
  await page.getByLabel('Show tasks').first().click();
  await expect(
    page.getByText('Release checklist', { exact: true }),
  ).toBeVisible();

  await statusGroup.getByLabel('Todo').uncheck();
  await statusGroup.getByLabel('In Progress').uncheck();
  await statusGroup.getByLabel('Done').check();
  await expect(page).toHaveURL(/status=Done/);
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(page).toHaveURL(/status=$/);
  await expect(statusGroup.getByLabel('Todo')).not.toBeChecked();
  await expect(statusGroup.getByLabel('In Progress')).not.toBeChecked();
  await expect(statusGroup.getByLabel('Done')).not.toBeChecked();
  await expect(page.getByText('Done checklist', { exact: true })).toBeVisible();

  const displayItemsGroup = page.getByRole('group', { name: 'Display items' });
  const taskRow = page
    .getByText('Release checklist', { exact: true })
    .locator('..');
  await displayItemsGroup.getByLabel('Depended Issue URL').check();
  await displayItemsGroup.getByLabel('Next Action Date').check();
  await displayItemsGroup.getByLabel('Next Action Hour').check();
  await expect(taskRow.getByLabel('Set depended issue URL')).toBeVisible();
  await expect(taskRow.getByLabel('Set next action date')).toBeVisible();
  await expect(taskRow.getByLabel('Set next action hour')).toBeVisible();

  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });

  const statusControl = taskRow.getByLabel('Set status');
  await armRedrawMeasurement(statusControl);
  await statusControl.selectOption({ label: 'In Progress' });
  await expectRedrawWithin50Milliseconds(page);
  await expect(statusControl).toHaveValue('In Progress');

  const storyControl = taskRow.getByLabel('Set story');
  const triggeredStoryCard = page.locator('li.console-story-list-row').filter({
    has: page.locator('.console-storytag').filter({ hasText: 'Triggered' }),
  });
  await triggeredStoryCard.getByLabel('Show tasks').click();
  await armRedrawMeasurement(storyControl);
  await storyControl.selectOption({ label: 'Triggered' });
  await expectRedrawWithin50Milliseconds(page);
  await expect(storyControl).toHaveValue('story-triggered');
  await expect(
    triggeredStoryCard.getByText('Release checklist', { exact: true }),
  ).toBeVisible();

  const dependedIssueUrlControl = taskRow.getByLabel('Set depended issue URL');
  const dependedIssueUrl = 'https://github.com/example/acme/issues/42';
  await dependedIssueUrlControl.pressSequentially(dependedIssueUrl);
  await expect
    .poll(() => readPendingOperationsByKind(page, 'DependedIssue'))
    .toHaveLength(0);
  await armRedrawMeasurement(dependedIssueUrlControl);
  await dependedIssueUrlControl.press('Tab');
  await expectRedrawWithin50Milliseconds(page);
  await expect(dependedIssueUrlControl).toHaveValue(dependedIssueUrl);
  await expect
    .poll(() => readPendingOperationsByKind(page, 'DependedIssue'))
    .toHaveLength(1);
  await dependedIssueUrlControl.focus();
  await dependedIssueUrlControl.press('Tab');
  await expect
    .poll(() => readPendingOperationsByKind(page, 'DependedIssue'))
    .toHaveLength(1);

  const nextActionDateControl = taskRow.getByLabel('Set next action date');
  await nextActionDateControl.fill('2026-12-25');
  await expect
    .poll(() => readPendingOperationsByKind(page, 'NextActionDate'))
    .toHaveLength(0);
  await armRedrawMeasurement(nextActionDateControl);
  await nextActionDateControl.press('Tab');
  await expectRedrawWithin50Milliseconds(page);
  await expect(nextActionDateControl).toHaveValue('2026-12-25');

  const nextActionHourControl = taskRow.getByLabel('Set next action hour');
  await armRedrawMeasurement(nextActionHourControl);
  await nextActionHourControl.selectOption({ label: '14' });
  await expectRedrawWithin50Milliseconds(page);
  await expect(nextActionHourControl).toHaveValue('14');

  const pending = await readPendingOperations(page);
  expect(pending).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'Status',
        projectItemId: 'item-1',
        value: { statusName: 'In Progress', commentBody: null },
      }),
      expect.objectContaining({
        kind: 'Story',
        projectItemId: 'item-1',
        value: { storyOptionId: 'story-triggered' },
      }),
      expect.objectContaining({
        kind: 'DependedIssue',
        projectItemId: 'item-1',
        value: {
          dependedIssueUrls: ['https://github.com/example/acme/issues/42'],
          replaceExisting: true,
        },
      }),
      expect.objectContaining({
        kind: 'NextActionDate',
        projectItemId: 'item-1',
        value: { nextActionDate: '2026-12-25' },
      }),
      expect.objectContaining({
        kind: 'NextActionHour',
        projectItemId: 'item-1',
        value: { nextActionHour: 14 },
      }),
    ]),
  );

  await page.getByLabel('Hide triggered').check();
  await expect(
    page.getByText('Triggered checklist', { exact: true }),
  ).not.toBeVisible();
  await expect(
    page.locator('.console-storytag').filter({ hasText: 'Triggered' }),
  ).toBeVisible();
  await page.getByLabel('Hide empty').check();
  await expect(
    page.locator('.console-storytag').filter({ hasText: 'Triggered' }),
  ).not.toBeVisible();
  await expect(page.getByText('Empty', { exact: true })).not.toBeVisible();
  await page.getByLabel('Hide archived').uncheck();
  await expect(
    page.locator('.console-storytag').filter({ hasText: 'Archived' }),
  ).toBeVisible();
  await page.getByLabel('Hide triggered').uncheck();

  const archivedRowMain = page
    .locator('.console-storytag')
    .filter({ hasText: 'Archived' })
    .locator('..');
  await archivedRowMain.getByLabel('Show tasks').click();
  await archivedRowMain.getByLabel('Hide tasks').click();
  await archivedRowMain.getByLabel('Show tasks').click();
  await page.getByText('Release checklist', { exact: true }).click();
  await expect(page).toHaveURL('/v2/projects/acme/items/item-1');
});

test('submits each story-level operation once with its contract value', async ({
  page,
}) => {
  await seedStoryTab(page);

  await page.getByRole('button', { name: 'Add story' }).click();
  await page.getByLabel('Story name').fill('Delivery');
  await page.getByLabel('Story color').selectOption('RED');
  await page.getByRole('button', { name: 'Save story' }).click();
  await page
    .getByText('Planning', { exact: true })
    .locator('..')
    .getByLabel('More options')
    .click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByLabel('Story name').fill('Planning renamed');
  await page.getByRole('button', { name: 'Save story' }).click();

  await expect
    .poll(async () => {
      const operations = await readPendingOperations(page);
      expect(operations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: 'StoryAdd',
            value: { storyName: 'Delivery', color: 'RED' },
          }),
          expect.objectContaining({
            kind: 'StoryRename',
            value: { storyOptionId: 'story-a', newName: 'Planning renamed' },
          }),
        ]),
      );
      expect(
        operations.filter(
          (operation): operation is PendingOperationRecord =>
            isPendingOperationRecord(operation) &&
            operation.kind === 'StoryAdd',
        ),
      ).toHaveLength(1);
      expect(
        operations.filter(
          (operation): operation is PendingOperationRecord =>
            isPendingOperationRecord(operation) &&
            operation.kind === 'StoryRename',
        ),
      ).toHaveLength(1);
    })
    .toBeUndefined();
});

test('commits story drafts only on submit and leaves unsent typing out of the store', async ({
  page,
}) => {
  await seedStoryTab(page);
  await page.getByRole('button', { name: 'Add story' }).click();
  const storyName = page.getByLabel('Story name');
  await storyName.pressSequentially('Never submitted');
  await expect
    .poll(() => readPendingOperationsByKind(page, 'StoryAdd'))
    .toHaveLength(0);
  await storyName.fill('Submitted story');
  await page.getByRole('button', { name: 'Save story' }).click();
  await expect
    .poll(() => readPendingOperationsByKind(page, 'StoryAdd'))
    .toHaveLength(1);
});

test('redraws stories and task rows from the device store in the submit tick without background redraw', async ({
  page,
}) => {
  await seedStoryTab(page);
  await page.getByRole('button', { name: 'Add story' }).click();
  await page.getByLabel('Story name').fill('Device story');
  await armRedrawMeasurement(page.getByLabel('Story name'));
  await page.getByRole('button', { name: 'Save story' }).click();
  await expectRedrawWithin50Milliseconds(page);
  await expect(page.getByText('Device story', { exact: true })).toBeVisible();
  await expect(page).not.toHaveURL(/sync/);
});

test('deleting a story records DeleteStory and moves its tasks to the V1 destination state', async ({
  page,
}) => {
  await seedStoryTab(page);
  const story = page.locator('.console-story-list-row').filter({
    has: page.getByText('Planning', { exact: true }),
  });
  await story.getByLabel('More options').click();
  await page.getByRole('menuitem', { name: 'Delete story' }).click();
  await page.getByRole('button', { name: 'Keep child tasks' }).click();
  await expect(page.getByText('Planning', { exact: true })).not.toBeVisible();
  await expect
    .poll(() => readPendingOperationsByKind(page, 'DeleteStory'))
    .toHaveLength(1);
  expect(await readPendingOperationsByKind(page, 'DeleteStory')).toEqual([
    expect.objectContaining({
      value: { storyOptionId: 'story-a' },
    }),
  ]);
  await expect(
    page.getByText('Release checklist', { exact: true }),
  ).not.toBeVisible();
});

test('sorts story cards by colour and records StorySortByColor', async ({
  page,
}) => {
  await seedStoryTab(page);
  await page.getByRole('button', { name: 'Sort by color' }).click();
  await expect
    .poll(() => page.locator('.console-storytag').allTextContents())
    .toEqual(['Triggered', 'Planning', 'Empty']);
  expect(
    await readPendingOperationsByKind(page, 'StorySortByColor'),
  ).toHaveLength(1);
});

test('creates a task in the expanded story with submitted title and body after redraw', async ({
  page,
}) => {
  await seedStoryTab(page);
  const story = page.locator('.console-story-list-row').filter({
    has: page.getByText('Planning', { exact: true }),
  });
  await story.getByLabel('Show tasks').click();
  await story.getByRole('button', { name: '+ Add task' }).click();
  await page.getByLabel('Task title').fill('New release task');
  await page.getByLabel('Task body').fill('Task body from story form');
  await armRedrawMeasurement(page.getByLabel('Task body'));
  await page.getByRole('button', { name: 'Create task' }).click();
  await expect
    .poll(() => readPendingOperationsByKind(page, 'CreateIssue'))
    .toHaveLength(1);
  expect(await readPendingOperationsByKind(page, 'CreateIssue')).toEqual([
    expect.objectContaining({
      value: expect.objectContaining({
        nameWithOwner: 'example/acme',
        title: 'New release task',
        body: 'Task body from story form',
        storyName: 'Planning',
      }),
    }),
  ]);
  await expectRedrawWithin50Milliseconds(page);
  await expect(
    story.getByText('New release task', { exact: true }),
  ).toBeVisible();
});

test('lists project agent options by id and name and records the selected Agent operation', async ({
  page,
}) => {
  await seedStoryTab(page);
  await page
    .locator('.console-story-list-row')
    .filter({ has: page.getByText('Planning', { exact: true }) })
    .getByLabel('Show tasks')
    .click();
  const taskRow = page
    .getByText('Release checklist', { exact: true })
    .locator('..');
  await page
    .getByRole('group', { name: 'Display items' })
    .getByLabel('Agent')
    .check();
  const agent = taskRow.getByLabel('Set agent');
  await expect(agent.locator('option')).toHaveText([
    '— agent —',
    'Agent A',
    'Agent B',
  ]);
  await expect(agent.locator('option').nth(1)).toHaveAttribute(
    'value',
    'agent-a',
  );
  await expect(agent.locator('option').nth(2)).toHaveAttribute(
    'value',
    'agent-b',
  );
  await agent.selectOption('agent-b');
  await expect
    .poll(() => readPendingOperationsByKind(page, 'Agent'))
    .toHaveLength(1);
  expect(await readPendingOperationsByKind(page, 'Agent')).toEqual([
    expect.objectContaining({ value: { agentOptionId: 'agent-b' } }),
  ]);
});

test('shows the rejected operation count and keeps the displayed story value unchanged', async ({
  page,
}) => {
  await seedStoryTab(page);
  await page.evaluate(async () => {
    const request = indexedDB.open('tdpm-console-v2');
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(
        'pendingOperations',
        'readwrite',
      );
      transaction.objectStore('pendingOperations').put({
        pjcode: 'acme',
        operationId: 'rejected-rename',
        kind: 'StoryRename',
        projectItemId: '',
        valueJson: JSON.stringify({
          kind: 'StoryRename',
          storyOptionId: 'story-a',
          newName: 'Rejected name',
        }),
        state: 'Rejected',
        attemptCount: 3,
        rejectionReason: 'Story no longer exists',
        createdAt: '2026-12-24T00:00:00.000Z',
      });
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  });
  await page.reload();
  await expect(page.getByTestId('rejected-operation-count')).toHaveText('1');
  await expect(page.getByText('Planning', { exact: true })).toBeVisible();
  await expect(
    page.getByText('Rejected name', { exact: true }),
  ).not.toBeVisible();
});
