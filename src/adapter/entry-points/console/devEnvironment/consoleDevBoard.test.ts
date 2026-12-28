import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { handleCreateIssue } from '../consoleOperationApi';
import { CONSOLE_LIST_TAB_NAMES } from '../consoleTabNames';
import {
  createConsoleDevBoard,
  createConsoleDevIssueRepository,
  writeConsoleDevBoardLists,
} from './consoleDevBoard';

const temporaryDirectories: string[] = [];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

type GeneratedList =
  | { items: { title: string }[] }
  | { stories: { items: { title: string }[] }[] };

type GeneratedListItem = {
  title: string;
  status?: string | null;
  story?: string;
  agent?: string | null;
};

const hasGeneratedListItems = (value: unknown): value is GeneratedList => {
  if (!isRecord(value)) return false;
  if (Array.isArray(value.items)) {
    return value.items.every(
      (item) => isRecord(item) && typeof item.title === 'string',
    );
  }
  return (
    Array.isArray(value.stories) &&
    value.stories.every(
      (story) =>
        isRecord(story) &&
        Array.isArray(story.items) &&
        story.items.every(
          (item) => isRecord(item) && typeof item.title === 'string',
        ),
    )
  );
};

const generatedListItems = (
  consoleDataOutputDir: string,
): GeneratedListItem[] =>
  CONSOLE_LIST_TAB_NAMES.flatMap((tab) => {
    const file = path.join(consoleDataOutputDir, 'dev', tab, 'list.json');
    const list: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!hasGeneratedListItems(list)) {
      throw new Error(`Generated list has invalid items: ${file}`);
    }
    return 'items' in list
      ? list.items
      : list.stories.flatMap((story) => story.items);
  });

const createTemporaryDirectory = (): string => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'console-dev-board-'),
  );
  temporaryDirectories.push(directory);
  return directory;
};

afterEach(() => {
  jest.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('console development board', () => {
  it('lists no recent issue updates without throwing', async () => {
    const board = createConsoleDevBoard({
      pjcode: 'dev',
      consoleDataOutputDir: createTemporaryDirectory(),
      devLogin: 'developer',
    });
    const repository = createConsoleDevIssueRepository(board);
    await expect(
      repository.listRecentlyUpdatedIssues('acme/tasks', null),
    ).resolves.toEqual([]);
  });

  it('returns the same found issue as getIssueByUrl for a write pre-read', async () => {
    const board = createConsoleDevBoard({
      pjcode: 'dev',
      consoleDataOutputDir: createTemporaryDirectory(),
      devLogin: 'developer',
    });
    const repository = createConsoleDevIssueRepository(board);
    await repository.createNewIssue(
      'acme',
      'tasks',
      'write pre-read issue',
      'body',
      [],
      [],
    );
    const issueUrl = 'https://github.com/acme/tasks/issues/1';

    const issue = await repository.getIssueByUrl(issueUrl);
    const preReadIssue =
      await repository.getIssueByUrlForWritePreRead(issueUrl);

    expect(preReadIssue).toEqual(issue);
  });

  test.each([
    { organization: 'acme', repository: 'tasks', title: 'first task' },
    { organization: 'example', repository: 'work', title: 'second task' },
  ])('stores created issues with increasing numbers', async (input) => {
    const board = createConsoleDevBoard({
      pjcode: 'dev',
      consoleDataOutputDir: createTemporaryDirectory(),
      devLogin: 'developer',
    });
    const repository = createConsoleDevIssueRepository(board);

    const firstNumber = await repository.createNewIssue(
      input.organization,
      input.repository,
      input.title,
      'body',
      [],
      [],
    );
    const secondNumber = await repository.createNewIssue(
      input.organization,
      input.repository,
      `${input.title} again`,
      'body',
      [],
      [],
    );
    const stored = await repository.getAllIssues(board.project.id);

    expect(firstNumber).toBe(1);
    expect(secondNumber).toBe(2);
    expect(stored.issues[0]).toEqual(
      expect.objectContaining({
        state: 'OPEN',
        title: input.title,
        nameWithOwner: `${input.organization}/${input.repository}`,
      }),
    );
  });

  test('writes the created issue to generated tab lists when added to the project', async () => {
    const consoleDataOutputDir = createTemporaryDirectory();
    const board = createConsoleDevBoard({
      pjcode: 'dev',
      consoleDataOutputDir,
      devLogin: 'developer',
    });
    const repository = createConsoleDevIssueRepository(board);
    const title = 'appears on the development board';
    await repository.createNewIssue('acme', 'tasks', title, 'body', [], []);

    await repository.addIssueToProject(
      board.project,
      'https://github.com/acme/tasks/issues/1',
    );

    const listFiles = CONSOLE_LIST_TAB_NAMES.map((tab) =>
      path.join(consoleDataOutputDir, 'dev', tab, 'list.json'),
    );
    const generatedItems = listFiles.flatMap((file) => {
      const list: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!hasGeneratedListItems(list)) {
        throw new Error(`Generated list has invalid items: ${file}`);
      }
      return 'items' in list
        ? list.items.map((item) => item.title)
        : list.stories.flatMap((story) =>
            story.items.map((item) => item.title),
          );
    });

    expect(generatedItems).toEqual(expect.arrayContaining([title]));
  });

  test('updates the generated story when an issue is assigned to a story', async () => {
    const consoleDataOutputDir = createTemporaryDirectory();
    const board = createConsoleDevBoard({
      pjcode: 'dev',
      consoleDataOutputDir,
      devLogin: 'developer',
    });
    const repository = createConsoleDevIssueRepository(board);
    const title = 'assigned to a story';
    const storyOption = board.project.story?.stories[0];
    if (storyOption === undefined || board.project.story === null) {
      throw new Error(
        'The console development board must define a story option',
      );
    }
    const projectWithStory = { ...board.project, story: board.project.story };
    const issueNumber = await repository.createNewIssue(
      'acme',
      'tasks',
      title,
      'body',
      [],
      [],
    );
    await repository.addIssueToProject(
      board.project,
      `https://github.com/acme/tasks/issues/${issueNumber}`,
    );
    const issue = await repository.get(
      `https://github.com/acme/tasks/issues/${issueNumber}`,
      board.project,
    );
    if (issue === null) throw new Error('The created issue must exist');

    await repository.updateStory(projectWithStory, issue, storyOption.id);

    const item = generatedListItems(consoleDataOutputDir).find(
      (candidate) => candidate.title === title,
    );
    expect(item).toEqual(expect.objectContaining({ story: storyOption.name }));
  });

  test('updates the generated agent when an issue is assigned to an agent', async () => {
    const consoleDataOutputDir = createTemporaryDirectory();
    const board = createConsoleDevBoard({
      pjcode: 'dev',
      consoleDataOutputDir,
      devLogin: 'developer',
    });
    const repository = createConsoleDevIssueRepository(board);
    const title = 'assigned to an agent';
    const agentOption = board.project.agent?.options[0];
    if (agentOption === undefined || board.project.agent === null) {
      throw new Error(
        'The console development board must define an agent option',
      );
    }
    const issueNumber = await repository.createNewIssue(
      'acme',
      'tasks',
      title,
      'body',
      [],
      [],
    );
    const issueUrl = `https://github.com/acme/tasks/issues/${issueNumber}`;
    await repository.addIssueToProject(board.project, issueUrl);

    await repository.setIssueAgentField(
      issueUrl,
      board.project,
      agentOption.id,
    );

    const item = generatedListItems(consoleDataOutputDir).find(
      (candidate) => candidate.title === title,
    );
    expect(item).toEqual(expect.objectContaining({ agent: agentOption.name }));
  });

  test.each([{ statusName: 'Preparation' }, { statusName: 'Todo by human' }])(
    'updates the generated status list for $statusName',
    async ({ statusName }) => {
      const consoleDataOutputDir = createTemporaryDirectory();
      const board = createConsoleDevBoard({
        pjcode: 'dev',
        consoleDataOutputDir,
        devLogin: 'developer',
      });
      const repository = createConsoleDevIssueRepository(board);
      const title = `status changed to ${statusName}`;
      const issueNumber = await repository.createNewIssue(
        'acme',
        'tasks',
        title,
        'body',
        [],
        [],
      );
      const issueUrl = `https://github.com/acme/tasks/issues/${issueNumber}`;
      await repository.addIssueToProject(board.project, issueUrl);
      const issue = await repository.get(issueUrl, board.project);
      const statusOption = board.project.status.statuses.find(
        (option) => option.name === statusName,
      );
      if (issue === null || statusOption === undefined) {
        throw new Error(
          'The console development board must define the issue and status option',
        );
      }

      await expect(
        repository.updateStatus(board.project, issue, statusOption.id),
      ).resolves.toBeUndefined();

      expect(generatedListItems(consoleDataOutputDir)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ title, status: statusOption.name }),
        ]),
      );
    },
  );

  test('creates and lists a comment on a development board issue', async () => {
    const board = createConsoleDevBoard({
      pjcode: 'dev',
      consoleDataOutputDir: createTemporaryDirectory(),
      devLogin: 'developer',
    });
    const repository = createConsoleDevIssueRepository(board);
    const issueNumber = await repository.createNewIssue(
      'acme',
      'tasks',
      'commented issue',
      'body',
      [],
      [],
    );
    const issueUrl = `https://github.com/acme/tasks/issues/${issueNumber}`;
    const body = 'Comment from the console development board test.';

    await expect(
      repository.createCommentByUrl(issueUrl, body),
    ).resolves.toEqual(expect.objectContaining({ body }));

    const comments = await repository.getIssueOrPullRequestComments(issueUrl);
    expect(comments).toEqual(
      expect.arrayContaining([expect.objectContaining({ body })]),
    );
  });

  test.each([
    {
      operation: 'addIssueToProject',
      invoke: async (
        repository: ReturnType<typeof createConsoleDevIssueRepository>,
        board: ReturnType<typeof createConsoleDevBoard>,
        missingUrl: string,
      ) => repository.addIssueToProject(board.project, missingUrl),
    },
    {
      operation: 'updateStory',
      invoke: async (
        repository: ReturnType<typeof createConsoleDevIssueRepository>,
        board: ReturnType<typeof createConsoleDevBoard>,
        missingUrl: string,
      ) => {
        const issue = await repository.get(missingUrl, board.project);
        if (issue !== null) throw new Error('The missing issue must not exist');
        const existingIssue = await repository.get(
          'https://github.com/acme/tasks/issues/1',
          board.project,
        );
        if (existingIssue === null) {
          throw new Error('The existing issue must exist');
        }
        if (board.project.story === null) {
          throw new Error('The development board must define a story field');
        }
        return repository.updateStory(
          { ...board.project, story: board.project.story },
          { ...existingIssue, url: missingUrl, itemId: '' },
          'workflow',
        );
      },
    },
    {
      operation: 'updateStatus',
      invoke: async (
        repository: ReturnType<typeof createConsoleDevIssueRepository>,
        board: ReturnType<typeof createConsoleDevBoard>,
        missingUrl: string,
      ) => {
        const existingIssue = await repository.get(
          'https://github.com/acme/tasks/issues/1',
          board.project,
        );
        if (existingIssue === null) {
          throw new Error('The existing issue must exist');
        }
        return repository.updateStatus(
          board.project,
          { ...existingIssue, url: missingUrl, itemId: '' },
          'awaiting-workspace',
        );
      },
    },
    {
      operation: 'setIssueAgentField',
      invoke: async (
        repository: ReturnType<typeof createConsoleDevIssueRepository>,
        board: ReturnType<typeof createConsoleDevBoard>,
        missingUrl: string,
      ) =>
        repository.setIssueAgentField(missingUrl, board.project, 'developer'),
    },
    {
      operation: 'createCommentByUrl',
      invoke: async (
        repository: ReturnType<typeof createConsoleDevIssueRepository>,
        _board: ReturnType<typeof createConsoleDevBoard>,
        missingUrl: string,
      ) => repository.createCommentByUrl(missingUrl, 'missing issue comment'),
    },
  ])('rejects a missing issue for $operation', async ({ invoke }) => {
    const board = createConsoleDevBoard({
      pjcode: 'dev',
      consoleDataOutputDir: createTemporaryDirectory(),
      devLogin: 'developer',
    });
    const repository = createConsoleDevIssueRepository(board);
    const missingUrl = 'https://github.com/acme/tasks/issues/404';
    await repository.createNewIssue(
      'acme',
      'tasks',
      'existing issue',
      'body',
      [],
      [],
    );

    await expect(invoke(repository, board, missingUrl)).rejects.toThrow(
      missingUrl,
    );
  });

  test.each(['status', 'comment'])(
    'rejects a missing issue URL for %s operations',
    async (operation) => {
      const board = createConsoleDevBoard({
        pjcode: 'dev',
        consoleDataOutputDir: createTemporaryDirectory(),
        devLogin: 'developer',
      });
      const repository = createConsoleDevIssueRepository(board);
      const missingUrl = 'https://github.com/acme/tasks/issues/404';

      if (operation === 'comment') {
        await expect(
          repository.createCommentByUrl(missingUrl, 'missing issue comment'),
        ).rejects.toThrow(missingUrl);
        return;
      }

      const issueNumber = await repository.createNewIssue(
        'acme',
        'tasks',
        'existing issue',
        'body',
        [],
        [],
      );
      const issueUrl = `https://github.com/acme/tasks/issues/${issueNumber}`;
      const issue = await repository.get(issueUrl, board.project);
      const statusOption = board.project.status.statuses[0];
      if (issue === null || statusOption === undefined) {
        throw new Error(
          'The console development board must define the issue and status option',
        );
      }

      await expect(
        repository.updateStatus(
          board.project,
          { ...issue, url: missingUrl },
          statusOption.id,
        ),
      ).rejects.toThrow(missingUrl);
    },
  );

  test('creates one issue when the real create issue handler receives the same action twice', async () => {
    const board = createConsoleDevBoard({
      pjcode: 'dev',
      consoleDataOutputDir: createTemporaryDirectory(),
      devLogin: 'developer',
    });
    const repository = createConsoleDevIssueRepository(board);
    const context = {
      resolveIssueRepository: () => repository,
      resolveProject: async () => ({ pjcode: 'dev', project: board.project }),
      isPjcodeConfigured: () => true,
      isRepositoryConfigured: () => true,
      consoleDataOutputDir: null,
      createdIssueListingDelaysMs: [],
      issueAttachmentRepository: null,
      resolveProjectRepository: null,
      invalidateProject: null,
      updateProjectCacheEntry: null,
      patchItemIntoQueuedTab: null,
      resolveWorkflowProjectBinding: null,
      workflowRepositoryNameWithOwner: null,
    };
    const body = {
      actionId: 'console-dev-create-once',
      pjcode: 'dev',
      title: 'created once',
      nameWithOwner: 'acme/tasks',
      storyName: '',
    };

    await handleCreateIssue(context, body);
    await handleCreateIssue(context, body);
    const result = await repository.getAllIssues(board.project.id);

    expect(result.issues).toHaveLength(1);
  });

  test('creates an issue with the selected story and agent through the real handler', async () => {
    const consoleDataOutputDir = createTemporaryDirectory();
    const board = createConsoleDevBoard({
      pjcode: 'dev',
      consoleDataOutputDir,
      devLogin: 'developer',
    });
    const repository = createConsoleDevIssueRepository(board);
    const context = {
      resolveIssueRepository: () => repository,
      resolveProject: async () => ({ pjcode: 'dev', project: board.project }),
      isPjcodeConfigured: () => true,
      isRepositoryConfigured: () => true,
      consoleDataOutputDir: null,
      createdIssueListingDelaysMs: [],
      issueAttachmentRepository: null,
      resolveProjectRepository: null,
      invalidateProject: null,
      updateProjectCacheEntry: null,
      patchItemIntoQueuedTab: null,
      resolveWorkflowProjectBinding: null,
      workflowRepositoryNameWithOwner: null,
    };
    const storyOption = board.project.story?.stories[0];
    const agentOption = board.project.agent?.options[0];
    if (storyOption === undefined || agentOption === undefined) {
      throw new Error(
        'The console development board must define story and agent options',
      );
    }
    const title = 'created with story and agent';
    const result = await handleCreateIssue(context, {
      actionId: 'console-dev-create-with-fields',
      pjcode: 'dev',
      title,
      nameWithOwner: 'acme/tasks',
      storyName: storyOption.name,
      agentOptionId: agentOption.id,
    });

    expect(result.body).toEqual(expect.objectContaining({ ok: true }));
    expect(result.body).not.toHaveProperty('failedStep');
    const item = generatedListItems(consoleDataOutputDir).find(
      (candidate) => candidate.title === title,
    );
    expect(item).toEqual(
      expect.objectContaining({
        story: storyOption.name,
        agent: agentOption.name,
      }),
    );
  });

  test.each([
    {
      boundDescription: 'before its creation',
      resolveBound: (createdAfterMs: number) => createdAfterMs - 60_000,
      expectedTitles: ['bounded listing task'],
    },
    {
      boundDescription: 'at or before its creation',
      resolveBound: (createdAfterMs: number) => createdAfterMs,
      expectedTitles: ['bounded listing task'],
    },
    {
      boundDescription: 'after its creation',
      resolveBound: (_createdAfterMs: number, createdBeforeMs: number) =>
        createdBeforeMs + 1,
      expectedTitles: [],
    },
    {
      boundDescription: 'one hour after its creation',
      resolveBound: (_createdAfterMs: number, createdBeforeMs: number) =>
        createdBeforeMs + 3_600_000,
      expectedTitles: [],
    },
  ])(
    'lists a created issue by creator only when the creation bound is $boundDescription',
    async ({ resolveBound, expectedTitles }) => {
      const board = createConsoleDevBoard({
        pjcode: 'dev',
        consoleDataOutputDir: createTemporaryDirectory(),
        devLogin: 'developer',
      });
      const repository = createConsoleDevIssueRepository(board);
      const creator = await repository.getAuthenticatedUserLogin();
      const title = 'bounded listing task';
      const createdAfterMs = Date.now();
      await repository.createNewIssue('acme', 'tasks', title, 'body', [], []);
      const createdBeforeMs = Date.now();
      const query = {
        owner: 'acme',
        repositoryName: 'tasks',
        creator,
        title,
        actionId: 'console-dev-bounded-listing',
        createdNotBeforeMs: resolveBound(createdAfterMs, createdBeforeMs),
      };

      const listed = await repository.listIssuesCreatedSince(query);

      expect(listed.map((issue) => issue.title)).toEqual(expectedTitles);
    },
  );

  test('returns the configured development login', async () => {
    const board = createConsoleDevBoard({
      pjcode: 'dev',
      consoleDataOutputDir: createTemporaryDirectory(),
      devLogin: 'local-developer',
    });

    await expect(
      createConsoleDevIssueRepository(board).getAuthenticatedUserLogin(),
    ).resolves.toBe('local-developer');
  });

  test('rejects an unused repository operation as not implemented', async () => {
    const board = createConsoleDevBoard({
      pjcode: 'dev',
      consoleDataOutputDir: createTemporaryDirectory(),
      devLogin: 'developer',
    });

    await expect(
      createConsoleDevIssueRepository(board).removeIssueFromProject(
        board.project,
        'https://github.com/acme/tasks/issues/1',
      ),
    ).rejects.toThrow('not implemented in the console development environment');
  });

  test('does not call fetch while creating and adding an issue', async () => {
    const board = createConsoleDevBoard({
      pjcode: 'dev',
      consoleDataOutputDir: createTemporaryDirectory(),
      devLogin: 'developer',
    });
    const repository = createConsoleDevIssueRepository(board);
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('fetch must not be called');
    });

    await repository.createNewIssue(
      'acme',
      'tasks',
      'offline task',
      'body',
      [],
      [],
    );
    await repository.addIssueToProject(
      board.project,
      'https://github.com/acme/tasks/issues/1',
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('regenerates lists from board state', () => {
    const board = createConsoleDevBoard({
      pjcode: 'dev',
      consoleDataOutputDir: createTemporaryDirectory(),
      devLogin: 'developer',
    });

    expect(() => writeConsoleDevBoardLists(board)).not.toThrow();
  });
});
