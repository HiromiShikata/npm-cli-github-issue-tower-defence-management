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

type DeferredWriteCase = {
  name: string;
  requests: Array<{
    repository: 'a' | 'b';
    status: string;
    advanceBeforeRequestMs?: number;
  }>;
};

describe('FileSystemConsoleTabsRepository shared deferred writes', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tabs-shared-deferred-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const cases: DeferredWriteCase[] = [
    {
      name: 'keeps writes from separately created instances in request order',
      requests: [
        { repository: 'a', status: 'W1' },
        { repository: 'b', status: 'W2' },
      ],
    },
    {
      name: 'uses request order when instance B exists before instance A writes',
      requests: [
        { repository: 'b', status: 'W0' },
        { repository: 'a', status: 'W1', advanceBeforeRequestMs: 1000 },
        { repository: 'b', status: 'W2' },
      ],
    },
  ];

  test.each(cases)('$name', ({ requests }) => {
    jest.useFakeTimers();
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
      status: 'Initial',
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
    const queuedPath = listPaths.get('queued');
    if (queuedPath === undefined) throw new Error('Missing queued list path');
    fs.writeFileSync(lockPath, 'live holder');
    const repositories = {
      a: new FileSystemConsoleTabsRepository(directory, projectCode),
      b: new FileSystemConsoleTabsRepository(directory, projectCode),
    };

    for (const request of requests) {
      if (request.advanceBeforeRequestMs !== undefined) {
        jest.advanceTimersByTime(request.advanceBeforeRequestMs);
      }
      repositories[request.repository].patchIssueTabTransition({
        projectItemId,
        item: { ...item, status: request.status },
        targetTabName: 'queued',
      });
    }

    expect(readItems(queuedPath)).toEqual([]);
    fs.unlinkSync(lockPath);
    jest.runAllTimers();

    expect(readItems(queuedPath)).toEqual([
      expect.objectContaining({ status: requests.at(-1)?.status }),
    ]);
  });

  test('applies a new instance immediately after the shared queue drains', () => {
    jest.useFakeTimers();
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
      status: 'W1',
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
    const queuedPath = path.join(directory, projectCode, 'queued', 'list.json');
    fs.mkdirSync(path.dirname(queuedPath), { recursive: true });
    fs.writeFileSync(queuedPath, JSON.stringify({ items: [] }));
    const lockPath = path.join(
      directory,
      projectCode,
      '.console-list-write.lock',
    );
    fs.writeFileSync(lockPath, 'live holder');
    const first = new FileSystemConsoleTabsRepository(directory, projectCode);
    const second = new FileSystemConsoleTabsRepository(directory, projectCode);
    first.patchIssueTabTransition({
      projectItemId,
      item,
      targetTabName: 'queued',
    });
    second.patchIssueTabTransition({
      projectItemId,
      item: { ...item, status: 'W2' },
      targetTabName: 'queued',
    });
    fs.unlinkSync(lockPath);
    jest.runAllTimers();

    const third = new FileSystemConsoleTabsRepository(directory, projectCode);
    third.patchIssueTabTransition({
      projectItemId,
      item: { ...item, status: 'W3' },
      targetTabName: 'queued',
    });

    expect(readItems(queuedPath)).toEqual([
      expect.objectContaining({ status: 'W3' }),
    ]);
  });
});
