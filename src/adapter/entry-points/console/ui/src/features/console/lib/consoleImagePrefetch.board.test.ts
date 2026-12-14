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
  it('groups the items of each project and marks a project settled only when every tab has loaded', () => {
    const cases: Array<{
      name: string;
      snapshotsByProject: BoardSnapshots;
      expected: Array<{
        boardKey: string;
        settled: boolean;
        itemUrls: string[];
      }>;
    }> = [
      {
        name: 'every tab of a project loaded',
        snapshotsByProject: {
          alpha: boardSnapshots(
            Object.fromEntries(
              CONSOLE_TABS.map((tab) => [
                tab.name,
                snapshot([item(`alpha-${tab.name}`)]),
              ]),
            ) as Partial<Record<ConsoleTabName, ConsoleTabSnapshot>>,
          ),
        },
        expected: [
          {
            boardKey: 'alpha',
            settled: true,
            itemUrls: CONSOLE_TABS.map((tab) => `alpha-${tab.name}`),
          },
        ],
      },
      {
        name: 'one tab still loading',
        snapshotsByProject: {
          alpha: boardSnapshots({ prs: snapshot([item('alpha-prs')]) }),
          beta: boardSnapshots({
            'todo-by-human': snapshot([item('beta-todo')]),
          }),
        },
        expected: [
          { boardKey: 'alpha', settled: false, itemUrls: ['alpha-prs'] },
          { boardKey: 'beta', settled: false, itemUrls: ['beta-todo'] },
        ],
      },
    ];
    for (const testCase of cases) {
      expect({
        name: testCase.name,
        groups: buildBoardImageGroups(testCase.snapshotsByProject),
      }).toEqual({ name: testCase.name, groups: testCase.expected });
    }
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
});
