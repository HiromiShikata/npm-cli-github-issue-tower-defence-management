import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConsoleListItem } from '../../../domain/usecases/console/GenerateConsoleListsUseCase';
import { FileSystemConsoleTabsRepository } from './FileSystemConsoleTabsRepository';

const readItems = (filePath: string): unknown[] => {
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('items' in parsed) ||
    !Array.isArray(parsed.items)
  ) {
    throw new Error('Expected list items');
  }
  return parsed.items;
};

describe('FileSystemConsoleTabsRepository deferred writes', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tabs-deferred-order-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('applies lock-deferred transitions for one project in request order', () => {
    jest.useFakeTimers();
    const consoleError = jest.spyOn(console, 'error').mockImplementation();
    const projectCode = 'board';
    const projectItemId = 'item-a';
    const item: ConsoleListItem = {
      number: 1,
      title: 'Issue A',
      url: 'https://github.com/acme/one/issues/1',
      repo: 'acme/one',
      nameWithOwner: 'acme/one',
      projectItemId,
      itemId: projectItemId,
      isPr: false,
      story: 'Story A',
      storyOptionId: 'story-a',
      status: 'In Progress',
      agent: null,
      agentOptionId: null,
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
      labels: [],
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:00.000Z',
      bodyDigest: '',
      commentCount: 0,
      lastCommentId: null,
      lastCommentUpdatedAt: null,
      relatedOpenPullRequestUrls: [],
    };
    const firstTransitionItem = { ...item, status: 'Queued' };
    const secondTransitionItem = { ...item, status: 'Todo' };
    const tabItems: Array<[string, ConsoleListItem[]]> = [
      ['todo-by-human', []],
      ['workflow-blocker', []],
      ['prs', [item]],
      ['failed-preparation', []],
      ['queued', []],
      ['stories', []],
    ];
    const listPaths = new Map<string, string>(
      tabItems.map(([tabName, items]) => {
        const filePath = path.join(
          directory,
          projectCode,
          tabName,
          'list.json',
        );
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, JSON.stringify({ items }));
        return [tabName, filePath] as const;
      }),
    );
    const lockPath = path.join(
      directory,
      projectCode,
      '.console-list-write.lock',
    );
    const pathFor = (tabName: string): string => {
      const filePath = listPaths.get(tabName);
      if (filePath === undefined)
        throw new Error(`Missing path for ${tabName}`);
      return filePath;
    };
    fs.writeFileSync(lockPath, 'live holder');
    const repository = new FileSystemConsoleTabsRepository(
      directory,
      projectCode,
    );

    try {
      repository.patchIssueTabTransition({
        projectItemId,
        item: firstTransitionItem,
        targetTabName: 'queued',
      });

      expect(readItems(pathFor('prs'))).toEqual([item]);
      expect(readItems(pathFor('queued'))).toEqual([]);
      expect(readItems(pathFor('todo-by-human'))).toEqual([]);

      fs.unlinkSync(lockPath);
      repository.patchIssueTabTransition({
        projectItemId,
        item: secondTransitionItem,
        targetTabName: 'todo-by-human',
      });
      jest.runOnlyPendingTimers();

      expect(readItems(pathFor('prs'))).toEqual([]);
      expect(readItems(pathFor('queued'))).toEqual([]);
      expect(readItems(pathFor('todo-by-human'))).toEqual([
        secondTransitionItem,
      ]);
      expect(consoleError).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });
});
