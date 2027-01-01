import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConsoleStoriesTab } from '../../../domain/usecases/console/GenerateConsoleListsUseCase';
import { FileSystemConsoleTabsRepository } from './FileSystemConsoleTabsRepository';

const isJsonRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isJsonArray = (value: unknown): value is unknown[] =>
  Array.isArray(value);

const readJsonRecord = (filePath: string): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!isJsonRecord(parsed)) throw new Error('Expected a JSON object');
  return parsed;
};

describe('FileSystemConsoleTabsRepository issue updates', () => {
  let directory: string;
  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tabs-updates-'));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('reuses unchanged list files across calls and repository instances', () => {
    const file = path.join(directory, 'board', 'prs', 'list.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        items: [
          { repo: 'acme/one', url: 'https://github.com/acme/one/issues/1' },
        ],
      }),
    );
    const readFileSync = jest.spyOn(fs, 'readFileSync');
    const listFileReads = (filePath: string): number =>
      readFileSync.mock.calls.filter(
        ([readPath]) => String(readPath) === filePath,
      ).length;

    const repository = new FileSystemConsoleTabsRepository(directory, 'board');
    expect(repository.listRepositoryNamesWithOwner()).toEqual(['acme/one']);
    expect(listFileReads(file)).toBe(1);
    expect(repository.listRepositoryNamesWithOwner()).toEqual(['acme/one']);
    expect(
      new FileSystemConsoleTabsRepository(
        directory,
        'board',
      ).listRepositoryNamesWithOwner(),
    ).toEqual(['acme/one']);
    expect(listFileReads(file)).toBe(1);

    const patchFile = path.join(directory, 'other', 'prs', 'list.json');
    fs.mkdirSync(path.dirname(patchFile), { recursive: true });
    fs.writeFileSync(
      patchFile,
      JSON.stringify({
        items: [
          { repo: 'acme/two', url: 'https://github.com/acme/two/issues/2' },
        ],
      }),
    );
    const patchRepository = new FileSystemConsoleTabsRepository(
      directory,
      'other',
    );
    patchRepository.patchIssueUpdates([]);
    expect(listFileReads(patchFile)).toBe(1);
    new FileSystemConsoleTabsRepository(directory, 'other').patchIssueUpdates(
      [],
    );
    expect(listFileReads(patchFile)).toBe(1);
    fs.writeFileSync(
      patchFile,
      JSON.stringify({
        items: [
          { repo: 'acme/two', url: 'https://github.com/acme/two/issues/2' },
          {
            repo: 'acme/three',
            url: 'https://github.com/acme/three/issues/3',
          },
        ],
      }),
    );
    new FileSystemConsoleTabsRepository(directory, 'other').patchIssueUpdates(
      [],
    );
    expect(listFileReads(patchFile)).toBe(2);

    fs.writeFileSync(
      file,
      JSON.stringify({
        items: [
          { repo: 'acme/one', url: 'https://github.com/acme/one/issues/1' },
          { repo: 'acme/three', url: 'https://github.com/acme/three/issues/3' },
        ],
      }),
    );
    expect(
      new FileSystemConsoleTabsRepository(
        directory,
        'board',
      ).listRepositoryNamesWithOwner(),
    ).toEqual(['acme/one', 'acme/three']);
    expect(listFileReads(file)).toBe(2);
  });

  it('covers every tab, top-level rows, and story rows', () => {
    const first = path.join(directory, 'board', 'prs', 'list.json');
    const second = path.join(directory, 'board', 'stories', 'list.json');
    fs.mkdirSync(path.dirname(first), { recursive: true });
    fs.mkdirSync(path.dirname(second), { recursive: true });
    fs.writeFileSync(
      first,
      JSON.stringify({
        items: [
          {
            url: 'https://github.com/a/r/issues/1',
            repo: 'a/r',
            updatedAt: '2026-12-27T00:00:00.000Z',
            commentCount: 1,
          },
        ],
      }),
    );
    const storiesTab: ConsoleStoriesTab = {
      pjcode: 'board',
      generatedAt: '2026-08-16T04:19:32Z',
      statusOptions: [],
      agentOptions: [],
      storyOrder: ['Story A'],
      storyColors: {},
      defaultNameWithOwner: null,
      stories: [
        {
          storyName: 'Story A',
          storyOptionId: 'story-a',
          color: 'BLUE',
          description: '',
          openItemCount: 1,
          storyViewUrl: null,
          items: [
            {
              number: 3,
              title: 'Issue',
              url: 'https://github.com/b/s/issues/3',
              repo: 'b/s',
              nameWithOwner: 'b/s',
              projectItemId: 'item-3',
              itemId: 'item-3',
              isPr: false,
              story: 'Story A',
              storyOptionId: 'story-a',
              status: 'Awaiting Owner',
              agent: null,
              agentOptionId: null,
              nextActionDate: null,
              nextActionHour: null,
              dependedIssueUrls: [],
              labels: [],
              createdAt: '2026-12-01T00:00:00.000Z',
              updatedAt: '2026-12-27T00:00:00.000Z',
              bodyDigest: '',
              commentCount: 0,
              lastCommentId: null,
              lastCommentUpdatedAt: null,
              relatedOpenPullRequestUrls: [],
            },
          ],
        },
      ],
    };
    fs.writeFileSync(second, JSON.stringify(storiesTab));
    const untouched = path.join(directory, 'board', 'queued', 'list.json');
    fs.mkdirSync(path.dirname(untouched), { recursive: true });
    fs.writeFileSync(
      untouched,
      JSON.stringify({
        items: [
          {
            url: 'https://github.com/c/t/issues/4',
            repo: 'c/t',
            updatedAt: '2026-12-27T00:00:00.000Z',
            commentCount: 0,
          },
        ],
      }),
    );
    const untouchedContent = fs.readFileSync(untouched, 'utf8');
    const unchanged = fs.readFileSync(first, 'utf8');
    const repository = new FileSystemConsoleTabsRepository(directory, 'board');
    for (const tab of [
      'todo-by-human',
      'workflow-blocker',
      'failed-preparation',
      'queued',
    ]) {
      const file = path.join(directory, 'board', tab, 'list.json');
      const repositoryName = tab === 'queued' ? 'c/t' : `${tab}/r`;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(
        file,
        JSON.stringify({
          items: [
            {
              url: `https://github.com/${repositoryName}/issues/2`,
              repo: repositoryName,
              updatedAt: '2026-12-27T00:00:00.000Z',
              commentCount: 0,
            },
          ],
        }),
      );
    }
    fs.writeFileSync(untouched, untouchedContent);
    expect(repository.listRepositoryNamesWithOwner()).toEqual(
      expect.arrayContaining([
        'a/r',
        'b/s',
        'todo-by-human/r',
        'workflow-blocker/r',
        'failed-preparation/r',
        'c/t',
      ]),
    );
    repository.patchIssueUpdates([
      {
        url: 'https://github.com/a/r/issues/1',
        updatedAt: new Date('2026-12-28T00:00:00Z'),
        commentCount: 3,
      },
      {
        url: 'https://github.com/b/s/issues/3',
        updatedAt: new Date('2026-12-28T00:00:00Z'),
        commentCount: 5,
      },
      ...['todo-by-human', 'workflow-blocker', 'failed-preparation'].map(
        (tab) => ({
          url: `https://github.com/${tab}/r/issues/2`,
          updatedAt: new Date('2026-12-28T00:00:00Z'),
          commentCount: 2,
        }),
      ),
    ]);
    const firstItems = readJsonRecord(first).items;
    if (!isJsonArray(firstItems)) throw new Error('Expected list items');
    expect(firstItems[0]).toMatchObject({
      updatedAt: '2026-12-28T00:00:00.000Z',
      commentCount: 3,
    });
    const secondStories = readJsonRecord(second).stories;
    if (!isJsonArray(secondStories) || !isJsonRecord(secondStories[0])) {
      throw new Error('Expected stories');
    }
    const secondItems = secondStories[0].items;
    if (!isJsonArray(secondItems)) throw new Error('Expected story items');
    expect(secondItems[0]).toMatchObject({
      url: 'https://github.com/b/s/issues/3',
      updatedAt: '2026-12-28T00:00:00.000Z',
      commentCount: 5,
    });
    expect(unchanged).not.toBe(fs.readFileSync(first, 'utf8'));
    expect(fs.readFileSync(untouched, 'utf8')).toBe(untouchedContent);
  });

  it('skips a missing list silently and logs a broken list with its path', () => {
    const file = path.join(directory, 'board', 'prs', 'list.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{broken');
    const error = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const repository = new FileSystemConsoleTabsRepository(directory, 'board');
    expect(repository.listRepositoryNamesWithOwner()).toEqual([]);
    repository.patchIssueUpdates([]);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining(file),
      expect.anything(),
    );
    error.mockRestore();
  });

  it('persists an issue update watermark per project and reads it after a restart', () => {
    const repository = new FileSystemConsoleTabsRepository(directory, 'board');
    const watermark = new Date('2026-12-28T00:03:00.000Z');

    expect(repository.readIssueUpdateWatermark('acme/repo')).toBeNull();
    repository.writeIssueUpdateWatermark('acme/repo', watermark);

    const restartedRepository = new FileSystemConsoleTabsRepository(
      directory,
      'board',
    );
    expect(restartedRepository.readIssueUpdateWatermark('acme/repo')).toEqual(
      watermark,
    );
  });

  it('does not rewrite an unchanged issue update watermark', () => {
    const repository = new FileSystemConsoleTabsRepository(directory, 'board');
    const watermark = new Date('2026-12-28T00:03:00.000Z');
    const rename = jest.spyOn(fs, 'renameSync');

    repository.writeIssueUpdateWatermark('acme/repo', watermark);
    repository.writeIssueUpdateWatermark('acme/repo', watermark);

    expect(rename).toHaveBeenCalledTimes(1);
    expect(repository.readIssueUpdateWatermark('acme/repo')).toEqual(watermark);
  });

  it('persists a changed issue update watermark', () => {
    const repository = new FileSystemConsoleTabsRepository(directory, 'board');
    const first = new Date('2026-12-28T00:03:00.000Z');
    const second = new Date('2026-12-28T00:04:00.000Z');
    const rename = jest.spyOn(fs, 'renameSync');

    repository.writeIssueUpdateWatermark('acme/repo', first);
    repository.writeIssueUpdateWatermark('acme/repo', second);

    expect(repository.readIssueUpdateWatermark('acme/repo')).toEqual(second);
    expect(rename).toHaveBeenCalledTimes(2);
  });

  it('does not interleave a comment patch with a live full-list writer lock', () => {
    const listPath = path.join(directory, 'board', 'prs', 'list.json');
    const lockPath = path.join(directory, 'board', '.console-list-write.lock');
    fs.mkdirSync(path.dirname(listPath), { recursive: true });
    fs.writeFileSync(
      listPath,
      JSON.stringify({
        items: [
          {
            url: 'https://github.com/acme/one/issues/1',
            updatedAt: '2026-12-28T00:00:00.000Z',
            commentCount: 1,
          },
        ],
      }),
    );
    fs.writeFileSync(lockPath, 'live holder');
    const repository = new FileSystemConsoleTabsRepository(directory, 'board');

    repository.patchIssueUpdates([
      {
        url: 'https://github.com/acme/one/issues/1',
        updatedAt: new Date('2026-12-28T00:01:00Z'),
        commentCount: 2,
      },
    ]);

    expect(readJsonRecord(listPath).items).toEqual([
      {
        url: 'https://github.com/acme/one/issues/1',
        updatedAt: '2026-12-28T00:00:00.000Z',
        commentCount: 1,
      },
    ]);
  });

  it('returns true without creating the write lock when no item changes', () => {
    const listPath = path.join(directory, 'board', 'prs', 'list.json');
    const lockPath = path.join(directory, 'board', '.console-list-write.lock');
    fs.mkdirSync(path.dirname(listPath), { recursive: true });
    const list = {
      items: [
        {
          url: 'https://github.com/acme/one/issues/1',
          updatedAt: '2026-12-28T00:01:00.000Z',
          commentCount: 1,
        },
      ],
    };
    fs.writeFileSync(listPath, JSON.stringify(list));
    const repository = new FileSystemConsoleTabsRepository(directory, 'board');
    const openSync = jest.spyOn(fs, 'openSync');

    try {
      expect(
        repository.patchIssueUpdates([
          {
            url: 'https://github.com/acme/one/issues/1',
            updatedAt: new Date('2026-12-28T00:00:00Z'),
            commentCount: 2,
          },
        ]),
      ).toBe(true);
      expect(
        openSync.mock.calls.some(([filePath]) => String(filePath) === lockPath),
      ).toBe(false);
      expect(fs.existsSync(lockPath)).toBe(false);
      expect(readJsonRecord(listPath)).toEqual(list);
    } finally {
      openSync.mockRestore();
    }
  });

  it('returns true without taking a held lock when no item changes', () => {
    const listPath = path.join(directory, 'board', 'prs', 'list.json');
    const lockPath = path.join(directory, 'board', '.console-list-write.lock');
    fs.mkdirSync(path.dirname(listPath), { recursive: true });
    fs.writeFileSync(
      listPath,
      JSON.stringify({
        items: [
          {
            url: 'https://github.com/acme/one/issues/1',
            updatedAt: '2026-12-28T00:01:00.000Z',
            commentCount: 1,
          },
        ],
      }),
    );
    fs.writeFileSync(lockPath, 'live holder');
    const repository = new FileSystemConsoleTabsRepository(directory, 'board');

    expect(
      repository.patchIssueUpdates([
        {
          url: 'https://github.com/acme/one/issues/1',
          updatedAt: new Date('2026-12-28T00:00:00Z'),
          commentCount: 2,
        },
      ]),
    ).toBe(true);
    expect(fs.readFileSync(lockPath, 'utf8')).toBe('live holder');
  });

  it('defers a move while a live write lock is held and applies it once the lock is free', () => {
    jest.useFakeTimers();
    const consoleError = jest.spyOn(console, 'error').mockImplementation();
    try {
      const listPath = path.join(directory, 'board', 'prs', 'list.json');
      const queuedPath = path.join(directory, 'board', 'queued', 'list.json');
      const lockPath = path.join(
        directory,
        'board',
        '.console-list-write.lock',
      );
      fs.mkdirSync(path.dirname(listPath), { recursive: true });
      fs.mkdirSync(path.dirname(queuedPath), { recursive: true });
      const item = {
        projectItemId: 'held',
        url: 'https://github.com/acme/one/issues/1',
        updatedAt: '2026-12-28T00:00:00.000Z',
        commentCount: 1,
      };
      fs.writeFileSync(listPath, JSON.stringify({ items: [item] }));
      fs.writeFileSync(queuedPath, JSON.stringify({ items: [] }));
      fs.writeFileSync(lockPath, 'live holder');
      const repository = new FileSystemConsoleTabsRepository(
        directory,
        'board',
      );

      repository.moveItemToQueuedTab('held', 'Todo');

      expect(readJsonRecord(listPath).items).toEqual([item]);
      expect(readJsonRecord(queuedPath).items).toEqual([]);
      expect(consoleError).toHaveBeenCalled();

      fs.unlinkSync(lockPath);
      jest.advanceTimersByTime(5000);

      expect(readJsonRecord(listPath).items).toEqual([item]);
      expect(readJsonRecord(queuedPath).items).toEqual([
        { ...item, status: 'Todo' },
      ]);
      expect(fs.existsSync(lockPath)).toBe(false);
    } finally {
      consoleError.mockRestore();
      jest.useRealTimers();
    }
  });

  it('logs an unreadable watermark file and treats it as missing', () => {
    const file = path.join(directory, 'board', '.issue-update-watermarks.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{broken');
    const error = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const repository = new FileSystemConsoleTabsRepository(directory, 'board');

    expect(repository.readIssueUpdateWatermark('acme/repo')).toBeNull();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining(file),
      expect.anything(),
    );
    error.mockRestore();
  });
  it('persists multiple issue update watermarks in one write', () => {
    const repository = new FileSystemConsoleTabsRepository(directory, 'board');
    const watermarks = new Map([
      ['acme/one', new Date('2026-12-28T00:03:00Z')],
      ['acme/two', new Date('2026-12-28T00:04:00Z')],
    ]);
    const rename = jest.spyOn(fs, 'renameSync');

    repository.writeIssueUpdateWatermarks(watermarks);

    expect(rename).toHaveBeenCalledTimes(1);
    const file = path.join(directory, 'board', '.issue-update-watermarks.json');
    expect(fs.existsSync(file)).toBe(true);
    const restarted = new FileSystemConsoleTabsRepository(directory, 'board');
    for (const [name, watermark] of watermarks) {
      expect(restarted.readIssueUpdateWatermark(name)).toEqual(watermark);
    }
  });

  it('does not rewrite unchanged batched issue update watermarks', () => {
    const repository = new FileSystemConsoleTabsRepository(directory, 'board');
    const watermarks = new Map([
      ['acme/one', new Date('2026-12-28T00:03:00Z')],
      ['acme/two', new Date('2026-12-28T00:04:00Z')],
    ]);
    for (const [name, watermark] of watermarks) {
      repository.writeIssueUpdateWatermark(name, watermark);
    }
    const file = path.join(directory, 'board', '.issue-update-watermarks.json');
    const before = fs.readFileSync(file, 'utf8');
    const rename = jest.spyOn(fs, 'renameSync');

    repository.writeIssueUpdateWatermarks(watermarks);

    expect(rename).not.toHaveBeenCalled();
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('does not move a stored issue update watermark backwards in a batched write', () => {
    const repository = new FileSystemConsoleTabsRepository(directory, 'board');
    const newer = new Date('2026-12-28T00:05:00Z');
    const older = new Date('2026-12-28T00:03:00Z');
    repository.writeIssueUpdateWatermark('acme/one', newer);
    const rename = jest.spyOn(fs, 'renameSync');

    repository.writeIssueUpdateWatermarks(new Map([['acme/one', older]]));

    expect(rename).not.toHaveBeenCalled();
    expect(
      new FileSystemConsoleTabsRepository(
        directory,
        'board',
      ).readIssueUpdateWatermark('acme/one'),
    ).toEqual(newer);
  });
});
