import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConsoleStoriesTab } from '../../../domain/usecases/console/GenerateConsoleListsUseCase';
import { FileSystemConsoleTabsRepository } from './FileSystemConsoleTabsRepository';

describe('FileSystemConsoleTabsRepository issue updates', () => {
  let directory: string;
  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tabs-updates-'));
  });
  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('covers every tab, top-level rows, and story rows', () => {
    const first = path.join(directory, 'board', 'prs', 'list.json');
    fs.mkdirSync(path.dirname(first), { recursive: true });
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
              url: 'https://github.com/b/s/issues/3',
              repo: 'b/s',
              nameWithOwner: 'b/s',
              updatedAt: '2026-12-27T00:00:00.000Z',
              commentCount: 0,
            } as never,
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
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(
        file,
        JSON.stringify({
          items: [
            {
              url: `https://github.com/${tab}/r/issues/2`,
              repo: `${tab}/r`,
              updatedAt: '2026-12-27T00:00:00.000Z',
              commentCount: 0,
            },
          ],
        }),
      );
    }
    expect(repository.listRepositoryNamesWithOwner()).toEqual(
      expect.arrayContaining([
        'a/r',
        'b/s',
        'todo-by-human/r',
        'workflow-blocker/r',
        'failed-preparation/r',
        'queued/r',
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
      ...[
        'todo-by-human',
        'workflow-blocker',
        'failed-preparation',
        'queued',
      ].map((tab) => ({
        url: `https://github.com/${tab}/r/issues/2`,
        updatedAt: new Date('2026-12-28T00:00:00Z'),
        commentCount: 2,
      })),
    ]);
    expect(JSON.parse(fs.readFileSync(first, 'utf8')).items[0]).toMatchObject({
      updatedAt: '2026-12-28T00:00:00.000Z',
      commentCount: 3,
    });
    expect(
      JSON.parse(fs.readFileSync(second, 'utf8')).stories[0].items[0],
    ).toMatchObject({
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
});
