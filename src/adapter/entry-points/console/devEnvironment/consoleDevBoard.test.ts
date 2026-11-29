import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { handleCreateIssue } from '../consoleOperationApi';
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

const hasGeneratedListItems = (
  value: unknown,
): value is GeneratedList => {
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

    const listFiles = fs
      .readdirSync(path.join(consoleDataOutputDir, 'dev'), {
        withFileTypes: true,
      })
      .filter((entry) => entry.isDirectory())
      .map((entry) =>
        path.join(consoleDataOutputDir, 'dev', entry.name, 'list.json'),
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
