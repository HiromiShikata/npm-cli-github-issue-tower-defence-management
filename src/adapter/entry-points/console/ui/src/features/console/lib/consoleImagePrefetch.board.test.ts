import type { ConsoleTabSnapshot } from '../hooks/useConsoleTabData';
import {
  CONSOLE_TABS,
  type ConsoleListItem,
  type ConsoleStoryEntry,
  type ConsoleTabName,
} from '../logic/types';
import {
  buildBoardImageGroups,
  buildBoardItemUrls,
  createImagePrefetcher,
} from './consoleImagePrefetch';

type BoardSnapshots = Record<
  string,
  Record<ConsoleTabName, ConsoleTabSnapshot | null>
>;

const item = (url: string): ConsoleListItem => ({
  number: 1,
  title: url,
  url,
  repo: 'repo',
  nameWithOwner: 'owner/repo',
  projectItemId: `project-item-${url}`,
  itemId: `item-${url}`,
  isPr: false,
  story: '',
  status: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-01-01T00:00:00Z',
  relatedOpenPullRequestUrls: [],
});

const snapshot = (
  items: ConsoleListItem[] = [],
  stories: ConsoleStoryEntry[] = [],
): ConsoleTabSnapshot => ({
  items,
  generatedAt: '2026-01-01T00:00:00Z',
  statusOptions: [],
  agentOptions: [],
  storyOptions: [],
  storyColors: {},
  stories,
  defaultNameWithOwner: null,
  fromCache: false,
  storyOrder: [],
  timerEndsAt: null,
  timerTotalSeconds: null,
});

const boardSnapshots = (
  entries: Partial<Record<ConsoleTabName, ConsoleTabSnapshot | null>>,
): Record<ConsoleTabName, ConsoleTabSnapshot | null> =>
  Object.fromEntries(
    CONSOLE_TABS.map(({ name }) => [name, entries[name] ?? null]),
  ) as Record<ConsoleTabName, ConsoleTabSnapshot | null>;

const story = (items: ConsoleListItem[]): ConsoleStoryEntry => ({
  storyName: 'Story',
  storyOptionId: 'story-option',
  color: 'BLUE',
  description: '',
  openItemCount: items.length,
  storyViewUrl: null,
  items,
});

describe('buildBoardImageGroups', () => {
  it('groups the item URLs of each project, across its tabs and stories', () => {
    const groups = buildBoardImageGroups({
      alpha: boardSnapshots({
        prs: snapshot([item('alpha-prs')]),
        'todo-by-human': snapshot([item('alpha-todo')]),
      }),
      beta: boardSnapshots({
        'failed-preparation': snapshot([item('beta-failed')]),
      }),
    });

    expect(groups).toEqual([
      { boardKey: 'alpha', itemUrls: ['alpha-todo', 'alpha-prs'] },
      { boardKey: 'beta', itemUrls: ['beta-failed'] },
    ]);
  });
});

describe('buildBoardItemUrls', () => {
  it('collects every board item URL across projects, tabs, and stories', () => {
    const cases: Array<{
      name: string;
      snapshotsByProject: BoardSnapshots;
      expected: string[];
    }> = [
      {
        name: 'items from several tabs in two projects',
        snapshotsByProject: {
          alpha: boardSnapshots({
            prs: snapshot([item('item-alpha-pr')]),
            queued: snapshot([item('item-alpha-queued')]),
          }),
          beta: boardSnapshots({
            'todo-by-human': snapshot([item('item-beta-todo')]),
            'failed-preparation': snapshot([item('item-beta-failed')]),
          }),
        },
        expected: [
          'item-alpha-pr',
          'item-alpha-queued',
          'item-beta-todo',
          'item-beta-failed',
        ],
      },
      {
        name: 'duplicate URL across tabs',
        snapshotsByProject: {
          alpha: boardSnapshots({
            prs: snapshot([item('duplicate-item')]),
            queued: snapshot([item('duplicate-item')]),
          }),
        },
        expected: ['duplicate-item'],
      },
      {
        name: 'null tab snapshot',
        snapshotsByProject: {
          alpha: boardSnapshots({
            prs: null,
            queued: snapshot([item('non-null-item')]),
          }),
        },
        expected: ['non-null-item'],
      },
      {
        name: 'story items',
        snapshotsByProject: {
          alpha: boardSnapshots({
            stories: snapshot([], [story([item('story-item')])]),
          }),
        },
        expected: ['story-item'],
      },
      {
        name: 'empty board',
        snapshotsByProject: {},
        expected: [],
      },
    ];

    for (const testCase of cases) {
      expect(buildBoardItemUrls(testCase.snapshotsByProject)).toEqual(
        testCase.expected,
      );
    }
  });
});

describe('board item image protection', () => {
  it('protects another project and releases an item removed from the board', () => {
    const protectImages = jest.fn();
    const asset = (name: string): string =>
      `https://github.com/user-attachments/assets/${name}`;
    const buildProxyUrl = (src: string, itemUrl: string): string =>
      `${itemUrl}:${src}`;
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl,
      fetchImage: () => Promise.resolve(),
      protectImages,
    });
    const snapshotsByProject: BoardSnapshots = {
      current: boardSnapshots({ prs: snapshot([item('current-item')]) }),
      other: boardSnapshots({ prs: snapshot([item('other-item')]) }),
      removed: boardSnapshots({ prs: snapshot([item('removed-item')]) }),
    };

    prefetcher.protectItems(buildBoardItemUrls(snapshotsByProject));
    prefetcher.enqueue('other-item', [`![other](${asset('other')})`]);
    prefetcher.enqueue('removed-item', [`![removed](${asset('removed')})`]);

    const nextSnapshotsByProject: BoardSnapshots = {
      current: snapshotsByProject.current,
      other: snapshotsByProject.other,
      removed: boardSnapshots({ prs: null }),
    };
    prefetcher.protectItems(buildBoardItemUrls(nextSnapshotsByProject));

    expect(protectImages).toHaveBeenLastCalledWith([
      `other-item:${asset('other')}`,
    ]);
  });

  it('reports every board first and only changed boards afterward', async () => {
    const protectImages = jest.fn().mockResolvedValue(true);
    const asset = (name: string): string =>
      `https://github.com/user-attachments/assets/${name}`;
    const buildProxyUrl = (src: string, itemUrl: string): string =>
      `${itemUrl}:${src}`;
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl,
      fetchImage: () => Promise.resolve(),
      protectImages,
    });

    prefetcher.enqueue('alpha-item', [`![alpha](${asset('alpha')})`]);
    prefetcher.enqueue('alpha-next', [`![next](${asset('alpha-next')})`]);
    prefetcher.enqueue('beta-item', [`![beta](${asset('beta')})`]);
    prefetcher.enqueue('gamma-item', [`![gamma](${asset('gamma')})`]);
    prefetcher.protectItems(
      ['gamma-item'],
      [
        { boardKey: 'alpha', itemUrls: ['alpha-item'] },
        { boardKey: 'beta', itemUrls: ['beta-item'] },
        { boardKey: 'gamma', itemUrls: ['gamma-item'] },
      ],
    );
    await Promise.resolve();

    prefetcher.protectItems(
      ['gamma-item'],
      [
        { boardKey: 'alpha', itemUrls: ['alpha-next'] },
        { boardKey: 'gamma', itemUrls: ['gamma-item'] },
      ],
    );

    expect(protectImages).toHaveBeenLastCalledWith(
      [`gamma-item:${asset('gamma')}`],
      [
        {
          boardKey: 'alpha',
          imageProxyUrls: [`alpha-next:${asset('alpha-next')}`],
          releasedImageProxyUrls: [`alpha-item:${asset('alpha')}`],
        },
        {
          boardKey: 'beta',
          imageProxyUrls: [],
          releasedImageProxyUrls: [`beta-item:${asset('beta')}`],
        },
      ],
    );
  });

  it('reports a board again after protection is rejected', async () => {
    const asset = (name: string): string =>
      `https://github.com/user-attachments/assets/${name}`;
    const protectImages = jest
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src, itemUrl) => `${itemUrl}:${src}`,
      fetchImage: () => Promise.resolve(),
      protectImages,
    });
    prefetcher.enqueue('alpha', [`![alpha](${asset('alpha')})`]);
    prefetcher.enqueue('beta', [`![beta](${asset('beta')})`]);
    prefetcher.protectItems(
      ['alpha'],
      [{ boardKey: 'alpha', itemUrls: ['alpha'] }],
    );
    await Promise.resolve();
    prefetcher.protectItems(
      ['alpha', 'beta'],
      [
        { boardKey: 'alpha', itemUrls: ['alpha'] },
        { boardKey: 'beta', itemUrls: ['beta'] },
      ],
    );
    await Promise.resolve();

    expect(protectImages).toHaveBeenLastCalledWith(
      [`alpha:${asset('alpha')}`, `beta:${asset('beta')}`],
      expect.arrayContaining([
        expect.objectContaining({
          boardKey: 'alpha',
          imageProxyUrls: [`alpha:${asset('alpha')}`],
        }),
      ]),
    );
  });

  it('warns and resends every board from a rejected protection report', async () => {
    const error = new Error('protection failed');
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const asset = (name: string): string =>
      `https://github.com/user-attachments/assets/${name}`;
    const protectImages = jest
      .fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValue(true);
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src, itemUrl) => `${itemUrl}:${src}`,
      fetchImage: () => Promise.resolve(),
      protectImages,
    });
    const groups = [
      { boardKey: 'alpha', itemUrls: ['alpha'] },
      { boardKey: 'beta', itemUrls: ['beta'] },
    ];
    prefetcher.enqueue('alpha', [`![alpha](${asset('alpha')})`]);
    prefetcher.enqueue('beta', [`![beta](${asset('beta')})`]);
    prefetcher.protectItems(['alpha', 'beta'], groups);
    await Promise.resolve();
    await Promise.resolve();

    prefetcher.protectItems(['alpha', 'beta'], groups);
    await Promise.resolve();

    expect(warn).toHaveBeenCalledWith(
      'Failed to send console image protection:',
      error,
    );
    expect(protectImages).toHaveBeenCalledTimes(2);
    expect(protectImages.mock.calls[1]).toEqual(protectImages.mock.calls[0]);
    warn.mockRestore();
  });

  it('keeps unresolved boards and released keys in the next report', async () => {
    const asset = (name: string): string =>
      `https://github.com/user-attachments/assets/${name}`;
    const protectImages = jest
      .fn()
      .mockReturnValue(new Promise<boolean>(() => {}));
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src, itemUrl) => `${itemUrl}:${src}`,
      fetchImage: () => Promise.resolve(),
      protectImages,
    });
    prefetcher.enqueue('alpha', [`![alpha](${asset('alpha')})`]);
    prefetcher.enqueue('beta', [`![beta](${asset('beta')})`]);
    prefetcher.protectItems(
      ['alpha'],
      [{ boardKey: 'alpha', itemUrls: ['alpha'] }],
    );
    prefetcher.protectItems(
      ['alpha', 'beta'],
      [
        { boardKey: 'alpha', itemUrls: [] },
        { boardKey: 'beta', itemUrls: ['beta'] },
      ],
    );

    expect(protectImages).toHaveBeenLastCalledWith(
      [`alpha:${asset('alpha')}`, `beta:${asset('beta')}`],
      expect.arrayContaining([
        expect.objectContaining({
          boardKey: 'alpha',
          imageProxyUrls: [],
          releasedImageProxyUrls: [`alpha:${asset('alpha')}`],
        }),
      ]),
    );
  });

  it('omits an unchanged board after protection is confirmed', async () => {
    const asset = (name: string): string =>
      `https://github.com/user-attachments/assets/${name}`;
    const protectImages = jest.fn().mockResolvedValue(true);
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src, itemUrl) => `${itemUrl}:${src}`,
      fetchImage: () => Promise.resolve(),
      protectImages,
    });
    prefetcher.enqueue('alpha', [`![alpha](${asset('alpha')})`]);
    prefetcher.enqueue('beta', [`![beta](${asset('beta')})`]);
    const groups = [{ boardKey: 'alpha', itemUrls: ['alpha'] }];
    prefetcher.protectItems(['alpha'], groups);
    await Promise.resolve();
    prefetcher.protectItems(
      ['alpha', 'beta'],
      [...groups, { boardKey: 'beta', itemUrls: ['beta'] }],
    );
    await Promise.resolve();

    expect(protectImages).toHaveBeenLastCalledWith(
      [`alpha:${asset('alpha')}`, `beta:${asset('beta')}`],
      [
        expect.objectContaining({
          boardKey: 'beta',
          imageProxyUrls: [`beta:${asset('beta')}`],
        }),
      ],
    );
  });

  it('keeps a changed board pending when an earlier report is confirmed', async () => {
    const asset = (name: string): string =>
      `https://github.com/user-attachments/assets/${name}`;
    let resolveFirst: (written: boolean) => void = () => undefined;
    let resolveSecond: (written: boolean) => void = () => undefined;
    const firstReply = new Promise<boolean>((resolve) => {
      resolveFirst = resolve;
    });
    const secondReply = new Promise<boolean>((resolve) => {
      resolveSecond = resolve;
    });
    const protectImages = jest
      .fn()
      .mockReturnValueOnce(firstReply)
      .mockReturnValueOnce(secondReply)
      .mockResolvedValue(true);
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src, itemUrl) => `${itemUrl}:${src}`,
      fetchImage: () => Promise.resolve(),
      protectImages,
    });
    prefetcher.enqueue('alpha', [`![alpha](${asset('alpha')})`]);
    prefetcher.enqueue('beta', [`![beta](${asset('beta')})`]);
    prefetcher.enqueue('gamma', [`![gamma](${asset('gamma')})`]);

    prefetcher.protectItems(
      ['alpha'],
      [{ boardKey: 'alpha', itemUrls: ['alpha'] }],
    );
    prefetcher.protectItems(
      ['alpha'],
      [
        { boardKey: 'alpha', itemUrls: ['alpha'] },
        { boardKey: 'beta', itemUrls: ['beta'] },
      ],
    );
    resolveFirst(true);
    resolveSecond(false);
    await Promise.resolve();
    await Promise.resolve();
    prefetcher.protectItems(
      ['alpha', 'beta', 'gamma'],
      [
        { boardKey: 'alpha', itemUrls: ['alpha'] },
        { boardKey: 'beta', itemUrls: ['beta'] },
        { boardKey: 'gamma', itemUrls: ['gamma'] },
      ],
    );

    expect(protectImages).toHaveBeenLastCalledWith(
      [
        `alpha:${asset('alpha')}`,
        `beta:${asset('beta')}`,
        `gamma:${asset('gamma')}`,
      ],
      [
        expect.objectContaining({ boardKey: 'beta' }),
        expect.objectContaining({ boardKey: 'gamma' }),
      ],
    );
  });

  it('reports only a changed board while another board reply is pending', () => {
    const asset = (name: string): string =>
      `https://github.com/user-attachments/assets/${name}`;
    const protectImages = jest
      .fn()
      .mockReturnValue(new Promise<boolean>(() => {}));
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src, itemUrl) => `${itemUrl}:${src}`,
      fetchImage: () => Promise.resolve(),
      protectImages,
    });
    prefetcher.enqueue('alpha', [`![alpha](${asset('alpha')})`]);
    prefetcher.enqueue('beta', [`![beta](${asset('beta')})`]);

    prefetcher.protectItems(
      ['alpha'],
      [{ boardKey: 'alpha', itemUrls: ['alpha'] }],
    );
    prefetcher.protectItems(
      ['alpha', 'beta'],
      [
        { boardKey: 'alpha', itemUrls: ['alpha'] },
        { boardKey: 'beta', itemUrls: ['beta'] },
      ],
    );

    expect(protectImages).toHaveBeenLastCalledWith(
      [`alpha:${asset('alpha')}`, `beta:${asset('beta')}`],
      [expect.objectContaining({ boardKey: 'beta' })],
    );
  });

  it.each([
    {
      name: 'its write failed and nothing else changed',
      written: false,
      added: false,
    },
    { name: 'images were added to it', written: true, added: true },
  ])('reports a board again when $name', async ({ written, added }) => {
    const asset = (name: string): string =>
      `https://github.com/user-attachments/assets/${name}`;
    const protectImages = jest.fn().mockResolvedValue(written);
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src, itemUrl) => `${itemUrl}:${src}`,
      fetchImage: () => Promise.resolve(),
      protectImages,
      protectAddedImages: jest.fn(),
    });
    const groups = [{ boardKey: 'alpha', itemUrls: ['alpha'] }];
    prefetcher.enqueue('alpha', [`![alpha](${asset('alpha')})`]);
    prefetcher.protectItems(['alpha'], groups);
    await Promise.resolve();
    if (added) {
      prefetcher.enqueue('alpha', [
        `![alpha](${asset('alpha')}) ![extra](${asset('extra')})`,
      ]);
    }
    prefetcher.protectItems(['alpha'], groups);

    expect(protectImages).toHaveBeenCalledTimes(2);
    expect(protectImages).toHaveBeenLastCalledWith(expect.any(Array), [
      expect.objectContaining({ boardKey: 'alpha' }),
    ]);
  });
});
