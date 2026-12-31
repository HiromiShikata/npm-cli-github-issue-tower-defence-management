import { readConsoleWebPushOwnerActedFingerprint } from './consoleWebPushFingerprint';

type ListsBody = { revision: number; tabs: Record<string, unknown> };

const readerFor = (listsByProject: Record<string, ListsBody>) => ({
  readLists: jest.fn((_dataDirectory: string, projectCode: string) => ({
    kind: 'ok',
    body: listsByProject[projectCode],
  })),
});

const tabWithRows = (rows: Record<string, Record<string, unknown>>) => ({
  document: { statusOptions: [] },
  order: Object.keys(rows),
  upserts: Object.entries(rows).map(([id, row]) => ({ id, row })),
});

const itemRow = (number: number, updatedAt: string) => ({
  url: `https://github.com/example/repo/issues/${number}`,
  title: `Item ${number}`,
  updatedAt,
});

const baseLists = (): Record<string, ListsBody> => ({
  acme: {
    revision: 10,
    tabs: {
      'todo-by-human': tabWithRows({ '1': itemRow(1, '2026-12-31T10:00:00Z') }),
      prs: tabWithRows({ '2': itemRow(2, '2026-12-31T10:05:00Z') }),
      queued: tabWithRows({ '3': itemRow(3, '2026-12-31T10:06:00Z') }),
      'workflow-blocker': tabWithRows({}),
    },
  },
});

const fingerprintOf = (listsByProject: Record<string, ListsBody>): string =>
  readConsoleWebPushOwnerActedFingerprint({
    reader: readerFor(listsByProject),
    dataDirectory: '/data',
    projectCodes: Object.keys(listsByProject),
  });

describe('readConsoleWebPushOwnerActedFingerprint', () => {
  it('returns the same fingerprint for the same owner-acted content', () => {
    expect(fingerprintOf(baseLists())).toBe(fingerprintOf(baseLists()));
  });

  it.each([
    {
      name: 'an owner-acted row changed by a comment (updatedAt moved)',
      change: (lists: Record<string, ListsBody>) => {
        lists.acme.tabs['todo-by-human'] = tabWithRows({
          '1': itemRow(1, '2026-12-31T11:00:00Z'),
        });
      },
    },
    {
      name: 'an item added to an owner-acted tab',
      change: (lists: Record<string, ListsBody>) => {
        lists.acme.tabs.prs = tabWithRows({
          '2': itemRow(2, '2026-12-31T10:05:00Z'),
          '4': itemRow(4, '2026-12-31T10:20:00Z'),
        });
      },
    },
    {
      name: 'an item removed from an owner-acted tab',
      change: (lists: Record<string, ListsBody>) => {
        lists.acme.tabs['todo-by-human'] = tabWithRows({});
      },
    },
    {
      name: 'a project other than the first one changed in an owner-acted tab',
      change: (lists: Record<string, ListsBody>) => {
        lists.beta = {
          revision: 1,
          tabs: {
            prs: tabWithRows({ '9': itemRow(9, '2026-12-31T09:00:00Z') }),
          },
        };
      },
    },
  ])('changes when $name', ({ change }) => {
    const before = baseLists();
    const after = baseLists();
    change(after);

    expect(fingerprintOf(after)).not.toBe(fingerprintOf(before));
  });

  it.each([
    {
      name: 'a row of a tab the owner does not act on',
      change: (lists: Record<string, ListsBody>) => {
        lists.acme.tabs.queued = tabWithRows({
          '3': itemRow(3, '2026-12-31T12:00:00Z'),
        });
      },
    },
    {
      name: 'a new item in a tab the owner does not act on',
      change: (lists: Record<string, ListsBody>) => {
        lists.acme.tabs['workflow-blocker'] = tabWithRows({
          '5': itemRow(5, '2026-12-31T12:30:00Z'),
        });
      },
    },
    {
      name: 'only the list revision number',
      change: (lists: Record<string, ListsBody>) => {
        lists.acme.revision = 11;
      },
    },
  ])('does not change when only $name moves', ({ change }) => {
    const before = baseLists();
    const after = baseLists();
    change(after);

    expect(fingerprintOf(after)).toBe(fingerprintOf(before));
  });

  it('ignores the key order of stored JSON objects', () => {
    const reordered = baseLists();
    reordered.acme.tabs['todo-by-human'] = {
      upserts: [{ row: itemRow(1, '2026-12-31T10:00:00Z'), id: '1' }],
      order: ['1'],
      document: { statusOptions: [] },
    };

    expect(fingerprintOf(reordered)).toBe(fingerprintOf(baseLists()));
  });

  it('treats a project whose lists cannot be read as having no owner-acted content', () => {
    const reader = {
      readLists: jest.fn((_dataDirectory: string, projectCode: string) =>
        projectCode === 'broken'
          ? { kind: 'invalid', message: 'since must be a non-negative integer' }
          : { kind: 'ok', body: baseLists().acme },
      ),
    };

    expect(
      readConsoleWebPushOwnerActedFingerprint({
        reader,
        dataDirectory: '/data',
        projectCodes: ['acme', 'broken'],
      }),
    ).toBe(
      readConsoleWebPushOwnerActedFingerprint({
        reader,
        dataDirectory: '/data',
        projectCodes: ['acme', 'broken'],
      }),
    );
  });
});
