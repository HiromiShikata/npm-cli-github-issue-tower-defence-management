import { readConsoleWebPushFingerprints } from './consoleWebPushFingerprint';

type ListsBody = { revision: number; tabs: Record<string, unknown> };

const readerFor = (listsByProject: Record<string, ListsBody>) => ({
  readLists: jest.fn((_dataDirectory: string, projectCode: string) => ({
    kind: 'ok',
    body: listsByProject[projectCode],
  })),
});

const tabWithRows = (
  rows: Record<string, Record<string, unknown>>,
  generatedAt = '2026-12-31T10:00:00Z',
) => ({
  document: { statusOptions: [], generatedAt },
  order: Object.keys(rows),
  upserts: Object.entries(rows).map(([id, row]) => ({ id, row })),
});

const itemRow = (
  number: number,
  updatedAt: string,
  createdAt = '2026-12-01T00:00:00Z',
) => ({
  url: `https://github.com/example/repo/issues/${number}`,
  title: `Item ${number}`,
  createdAt,
  updatedAt,
});

const baseListsWith = (options: {
  generatedAt?: string;
  createdAt?: string;
}): Record<string, ListsBody> => {
  const createdAt = options.createdAt ?? '2026-12-01T00:00:00Z';
  const generatedAt = options.generatedAt ?? '2026-12-31T10:00:00Z';
  return {
    acme: {
      revision: 10,
      tabs: {
        'todo-by-human': tabWithRows(
          { '1': itemRow(1, '2026-12-31T10:00:00Z', createdAt) },
          generatedAt,
        ),
        prs: tabWithRows(
          { '2': itemRow(2, '2026-12-31T10:05:00Z', createdAt) },
          generatedAt,
        ),
        queued: tabWithRows(
          { '3': itemRow(3, '2026-12-31T10:06:00Z', createdAt) },
          generatedAt,
        ),
        'workflow-blocker': tabWithRows({}, generatedAt),
      },
    },
  };
};

const baseLists = (): Record<string, ListsBody> => baseListsWith({});

const fingerprintsOf = (listsByProject: Record<string, ListsBody>) =>
  readConsoleWebPushFingerprints({
    reader: readerFor(listsByProject),
    dataDirectory: '/data',
    projectCodes: Object.keys(listsByProject),
  });

describe('readConsoleWebPushFingerprints', () => {
  it('returns the same fingerprints for the same content', () => {
    expect(fingerprintsOf(baseLists())).toEqual(fingerprintsOf(baseLists()));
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
  ])('changes the owner-acted fingerprint when $name', ({ change }) => {
    const before = baseLists();
    const after = baseLists();
    change(after);

    const beforeFingerprints = fingerprintsOf(before);
    const afterFingerprints = fingerprintsOf(after);
    expect(afterFingerprints.ownerActed).not.toBe(
      beforeFingerprints.ownerActed,
    );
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
  ])('changes only the other-tab fingerprint when $name', ({ change }) => {
    const before = baseLists();
    const after = baseLists();
    change(after);

    const beforeFingerprints = fingerprintsOf(before);
    const afterFingerprints = fingerprintsOf(after);
    expect(afterFingerprints.other).not.toBe(beforeFingerprints.other);
    expect(afterFingerprints.ownerActed).toBe(beforeFingerprints.ownerActed);
  });

  it('ignores a generatedAt-only change in every tab', () => {
    const regenerated = baseListsWith({ generatedAt: '2026-12-31T22:48:19Z' });

    expect(fingerprintsOf(regenerated)).toEqual(fingerprintsOf(baseLists()));
  });

  it('ignores a createdAt-only change of every row', () => {
    const recreated = baseListsWith({ createdAt: '2026-12-31T22:48:53.165Z' });

    expect(fingerprintsOf(recreated)).toEqual(fingerprintsOf(baseLists()));
  });

  it('ignores the list revision number', () => {
    const advanced = baseLists();
    advanced.acme.revision = 11;

    expect(fingerprintsOf(advanced)).toEqual(fingerprintsOf(baseLists()));
  });

  it('ignores the key order of stored JSON objects', () => {
    const reordered = baseLists();
    reordered.acme.tabs['todo-by-human'] = {
      upserts: [{ row: itemRow(1, '2026-12-31T10:00:00Z'), id: '1' }],
      order: ['1'],
      document: { generatedAt: '2026-12-31T10:00:00Z', statusOptions: [] },
    };

    expect(fingerprintsOf(reordered)).toEqual(fingerprintsOf(baseLists()));
  });

  it('treats a project whose lists cannot be read as having no content', () => {
    const reader = {
      readLists: jest.fn((_dataDirectory: string, projectCode: string) =>
        projectCode === 'broken'
          ? { kind: 'invalid', message: 'since must be a non-negative integer' }
          : { kind: 'ok', body: baseLists().acme },
      ),
    };
    const input = {
      reader,
      dataDirectory: '/data',
      projectCodes: ['acme', 'broken'],
    };

    expect(readConsoleWebPushFingerprints(input)).toEqual(
      readConsoleWebPushFingerprints(input),
    );
    expect(
      readConsoleWebPushFingerprints({ ...input, projectCodes: ['acme'] })
        .ownerActed,
    ).toBe(readConsoleWebPushFingerprints(input).ownerActed);
  });
});
