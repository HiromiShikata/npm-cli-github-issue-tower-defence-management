import {
  computeEffectiveOverlay,
  countPendingItems,
  filterPendingItems,
  isOverlayEntryActed,
  overlayCloseSuccessRead,
  overlayEntriesActedSinceSnapshot,
  overlayEntryClosedAtUpdate,
  overlayKeyForItem,
  overlayStatusSinceSnapshot,
  overlayStorageKey,
  removeOverlayEntry,
  writeOverlayEntry,
} from './overlay';
import type {
  ConsoleListItem,
  ConsoleOverlay,
  ConsoleOverlayStatus,
  ConsoleTabName,
} from './types';

const item = (number: number): ConsoleListItem => ({
  number,
  title: `Item ${number}`,
  url: `https://github.com/o/r/issues/${number}`,
  repo: 'o/r',
  nameWithOwner: 'o/r',
  projectItemId: `PVTI_${number}`,
  itemId: `PVTI_${number}`,
  isPr: false,
  relatedOpenPullRequestUrls: [],
  story: 'Story',
  status: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-06-10T00:00:00.000Z',
});

describe('overlay helpers', () => {
  it.each([
    {
      label: 'present done entry',
      entry: { ts: 100, mode: 'prs' as const, done: true },
      acted: true,
    },
    {
      label: 'present non-done entry',
      entry: {
        ts: 100,
        mode: 'prs' as const,
        story: { name: 'Story', color: 'BLUE' as const },
      },
      acted: false,
    },
    { label: 'missing entry', entry: undefined, acted: false },
  ])('classifies $label through the overlay helper', ({ entry, acted }) => {
    expect(isOverlayEntryActed(entry)).toBe(acted);
  });

  it('builds the per-project storage key', () => {
    expect(overlayStorageKey('acme')).toBe('pv_overlay_acme');
  });

  it('uses the projectItemId as the overlay key when present', () => {
    expect(overlayKeyForItem(item(5))).toBe('PVTI_5');
  });

  it('falls back to the itemId when the projectItemId is empty', () => {
    expect(overlayKeyForItem({ ...item(5), projectItemId: '' })).toBe('PVTI_5');
  });
});

describe('unsettled action overlays', () => {
  it('does not list a pressed task when reopening during a pending send', () => {
    const pressed = item(1);
    const remaining = item(2);
    const overlay = writeOverlayEntry(
      {},
      overlayKeyForItem(pressed),
      { done: true },
      'todo-by-human',
      1000,
    );
    const snapshot = {
      generatedAt: '1970-01-01T00:00:02.000Z',
      items: [pressed, remaining],
    };
    const snapshots = {
      prs: null,
      stories: null,
      'todo-by-human': snapshot,
      'workflow-blocker': null,
      'failed-preparation': null,
      queued: null,
    } satisfies Record<
      ConsoleTabName,
      { items: ConsoleListItem[]; generatedAt: string } | null
    >;
    const restoredOverlay = JSON.parse(
      JSON.stringify(overlay),
    ) as ConsoleOverlay;
    const pendingItemKeys = new Set([overlayKeyForItem(pressed)]);
    const effective = computeEffectiveOverlay(
      restoredOverlay,
      snapshots,
      pendingItemKeys,
    );

    expect(
      filterPendingItems(snapshot.items, effective, 'todo-by-human'),
    ).toEqual([remaining]);
  });

  it('keeps an unsettled pressed item hidden from a snapshot generated after the press', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: { ts: 1000, mode: 'todo-by-human', done: true },
    };
    const snapshots = {
      prs: null,
      stories: null,
      'todo-by-human': {
        generatedAt: '1970-01-01T00:00:02.000Z',
        items: [item(1)],
      },
      'workflow-blocker': null,
      'failed-preparation': null,
      queued: null,
    } satisfies Record<
      ConsoleTabName,
      { items: ConsoleListItem[]; generatedAt: string } | null
    >;

    expect(
      computeEffectiveOverlay(overlay, snapshots, new Set(['PVTI_1'])),
    ).toEqual(overlay);
  });
});

describe('isOverlayEntryActed', () => {
  it('treats a done entry as acted', () => {
    expect(isOverlayEntryActed({ ts: 100, mode: 'prs', done: true })).toBe(
      true,
    );
  });

  it('treats a missing entry as not acted', () => {
    expect(isOverlayEntryActed(undefined)).toBe(false);
  });

  it('treats an entry without done as not acted', () => {
    expect(
      isOverlayEntryActed({
        ts: 100,
        mode: 'prs',
        story: { name: 'Story', color: 'BLUE' },
      }),
    ).toBe(false);
  });

  it('treats a done entry as acted regardless of the mode it was written in', () => {
    expect(
      isOverlayEntryActed({ ts: 100, mode: 'todo-by-human', done: true }),
    ).toBe(true);
  });
});

describe('counts driven to zero do not revive on tab switch', () => {
  it('keeps a done item subtracted in the tab it was processed in', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: { ts: 500, mode: 'prs', done: true },
    };
    expect(countPendingItems([item(1)], overlay, 'prs')).toBe(0);
  });

  it('does not subtract a done item from a tab other than the one it was processed in', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: { ts: 100, mode: 'todo-by-human', done: true },
    };
    expect(countPendingItems([item(1)], overlay, 'prs')).toBe(1);
  });

  it('does not revive a done item even when an entry was processed before the snapshot it still appears in', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: { ts: 100, mode: 'prs', done: true },
    };
    expect(countPendingItems([item(1)], overlay, 'prs')).toBe(0);
  });

  it('shows a done item in a tab other than the one it was processed in', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: { ts: 100, mode: 'prs', done: true },
    };
    expect(countPendingItems([item(1)], overlay, 'todo-by-human')).toBe(1);
    expect(filterPendingItems([item(1)], overlay, 'todo-by-human')).toEqual([
      item(1),
    ]);
  });

  it('counts an item that has no done entry', () => {
    expect(countPendingItems([item(1)], {}, 'prs')).toBe(1);
  });
});

describe('filterPendingItems', () => {
  it('drops acted items and keeps the rest', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: { ts: 500, mode: 'prs', done: true },
    };
    const result = filterPendingItems([item(1), item(2)], overlay, 'prs');
    expect(result.map((entry) => entry.number)).toEqual([2]);
  });

  it('keeps the badge count and the filtered list consistent', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: { ts: 500, mode: 'prs', done: true },
    };
    const items = [item(1), item(2)];
    expect(countPendingItems(items, overlay, 'prs')).toBe(
      filterPendingItems(items, overlay, 'prs').length,
    );
  });
});

describe('workflow-blocker items are filtered by the done overlay like every other tab', () => {
  it('subtracts a processed workflow-blocker item from the count', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: { ts: 100, mode: 'workflow-blocker', done: true },
    };
    expect(
      countPendingItems([item(1), item(2)], overlay, 'workflow-blocker'),
    ).toBe(1);
  });

  it('removes a processed workflow-blocker item from the list', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: { ts: 100, mode: 'workflow-blocker', done: true },
    };
    const result = filterPendingItems(
      [item(1), item(2)],
      overlay,
      'workflow-blocker',
    );
    expect(result.map((entry) => entry.number)).toEqual([2]);
  });

  it('drives the count to zero when every workflow-blocker item is processed', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: { ts: 100, mode: 'workflow-blocker', done: true },
      PVTI_2: { ts: 100, mode: 'workflow-blocker', done: true },
    };
    expect(
      countPendingItems([item(1), item(2)], overlay, 'workflow-blocker'),
    ).toBe(0);
    expect(
      filterPendingItems([item(1), item(2)], overlay, 'workflow-blocker'),
    ).toEqual([]);
  });
});

describe('overlayEntriesActedSinceSnapshot', () => {
  it('drops an entry written before the snapshot was generated so the item is pending again', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: {
        ts: Date.parse('2026-08-04T00:20:00.000Z'),
        mode: 'todo-by-human',
        done: true,
      },
    };
    const acted = overlayEntriesActedSinceSnapshot(
      overlay,
      '2026-08-04T00:26:06Z',
    );
    expect(acted).toEqual({});
    expect(countPendingItems([item(1)], acted, 'todo-by-human')).toBe(1);
    expect(filterPendingItems([item(1)], acted, 'todo-by-human')).toEqual([
      item(1),
    ]);
  });

  it('keeps an entry written after the snapshot was generated so the item stays hidden', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: {
        ts: Date.parse('2026-08-04T00:30:00.000Z'),
        mode: 'todo-by-human',
        done: true,
      },
    };
    const acted = overlayEntriesActedSinceSnapshot(
      overlay,
      '2026-08-04T00:26:06Z',
    );
    expect(countPendingItems([item(1)], acted, 'todo-by-human')).toBe(0);
  });

  it('keeps an entry written at the exact snapshot generation time', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: {
        ts: Date.parse('2026-08-04T00:26:06Z'),
        mode: 'todo-by-human',
        done: true,
      },
    };
    expect(
      overlayEntriesActedSinceSnapshot(overlay, '2026-08-04T00:26:06Z'),
    ).toEqual(overlay);
  });

  it('suppresses nothing when the snapshot carries no parsable generation time', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: { ts: 500, mode: 'todo-by-human', done: true },
    };
    expect(overlayEntriesActedSinceSnapshot(overlay, '')).toEqual({});
  });
});

describe('removeOverlayEntry', () => {
  it('removes the named key from the overlay and leaves the rest intact', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: { ts: 100, mode: 'prs', done: true },
      PVTI_2: { ts: 200, mode: 'prs', done: true },
    };
    const next = removeOverlayEntry(overlay, 'PVTI_1');
    expect(next).toEqual({ PVTI_2: { ts: 200, mode: 'prs', done: true } });
  });

  it('returns the overlay unchanged when the key is absent', () => {
    const overlay: ConsoleOverlay = {
      PVTI_2: { ts: 200, mode: 'prs', done: true },
    };
    const next = removeOverlayEntry(overlay, 'PVTI_1');
    expect(next).toEqual(overlay);
    expect(next).not.toBe(overlay);
  });
});

describe('writeOverlayEntry', () => {
  it('stamps the timestamp and mode on write', () => {
    const next = writeOverlayEntry({}, 'PVTI_1', { done: true }, 'prs', 1234);
    expect(next.PVTI_1).toEqual({ done: true, ts: 1234, mode: 'prs' });
  });

  it('merges a patch into an existing entry while refreshing ts and mode', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: { ts: 100, mode: 'prs', done: true },
    };
    const next = writeOverlayEntry(
      overlay,
      'PVTI_1',
      { story: { name: 'New Story', color: 'GREEN' } },
      'todo-by-human',
      999,
    );
    expect(next.PVTI_1).toEqual({
      done: true,
      story: { name: 'New Story', color: 'GREEN' },
      ts: 999,
      mode: 'todo-by-human',
    });
  });
});

describe('writeOverlayEntry close time', () => {
  it('records the close time in closedAtMs on a closing write', () => {
    const next = writeOverlayEntry(
      {},
      'PVTI_1',
      { done: true, closed: true },
      'todo-by-human',
      5000,
    );
    expect(next.PVTI_1).toEqual({
      done: true,
      closedAtMs: 5000,
      ts: 5000,
      mode: 'todo-by-human',
    });
  });

  it('keeps the close time unchanged through a later status write', () => {
    const closed = writeOverlayEntry(
      {},
      'PVTI_1',
      { done: true, closed: true },
      'todo-by-human',
      5000,
    );
    const next = writeOverlayEntry(
      closed,
      'PVTI_1',
      { status: { name: 'In Tmux by human', color: 'BLUE' } },
      'todo-by-human',
      9000,
    );
    expect(next.PVTI_1).toEqual({
      done: true,
      closedAtMs: 5000,
      status: { name: 'In Tmux by human', color: 'BLUE' },
      ts: 9000,
      mode: 'todo-by-human',
    });
  });

  it('keeps the close time unchanged through a later story write', () => {
    const closed = writeOverlayEntry(
      {},
      'PVTI_1',
      { done: true, closed: true },
      'todo-by-human',
      5000,
    );
    const next = writeOverlayEntry(
      closed,
      'PVTI_1',
      { story: { name: 'New Story', color: 'GREEN' } },
      'todo-by-human',
      9000,
    );
    expect(next.PVTI_1).toHaveProperty('closedAtMs', 5000);
    expect(next.PVTI_1.ts).toBe(9000);
  });
});

describe('overlayCloseSuccessRead', () => {
  const baseRequest: Record<string, unknown> = {
    pjcode: 'acme',
    action: 'close',
    issueUrl: 'https://github.com/o/r/issues/1',
    projectItemId: 'PVTI_1',
  };
  const withoutKey = (key: string): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(baseRequest).filter(([entryKey]) => entryKey !== key),
    );
  const withValue = (key: string, value: unknown): Record<string, unknown> => ({
    ...baseRequest,
    [key]: value,
  });

  it('reads the pjcode, the projectItemId as key and the finite server closedAtMs of a close, and reads nothing else', () => {
    const validResponse = { ok: true, closedAtMs: 1767225640000 };
    const cases: {
      name: string;
      request: Record<string, unknown>;
      response: unknown;
      expected: { pjcode: string; key: string; closedAtMs: number } | null;
    }[] = [
      {
        name: 'valid request and response',
        request: baseRequest,
        response: validResponse,
        expected: { pjcode: 'acme', key: 'PVTI_1', closedAtMs: 1767225640000 },
      },
      {
        name: 'response is undefined',
        request: baseRequest,
        response: undefined,
        expected: null,
      },
      {
        name: 'response is null',
        request: baseRequest,
        response: null,
        expected: null,
      },
      {
        name: 'response is a string',
        request: baseRequest,
        response: 'ok',
        expected: null,
      },
      {
        name: 'response has no closedAtMs',
        request: baseRequest,
        response: { ok: true },
        expected: null,
      },
      {
        name: 'closedAtMs is NaN',
        request: baseRequest,
        response: { ok: true, closedAtMs: Number.NaN },
        expected: null,
      },
      {
        name: 'closedAtMs is Infinity',
        request: baseRequest,
        response: { ok: true, closedAtMs: Number.POSITIVE_INFINITY },
        expected: null,
      },
      {
        name: 'closedAtMs is a numeric string',
        request: baseRequest,
        response: { ok: true, closedAtMs: '1767225640000' },
        expected: null,
      },
      {
        name: 'request has no pjcode',
        request: withoutKey('pjcode'),
        response: validResponse,
        expected: null,
      },
      {
        name: 'request has an empty pjcode',
        request: withValue('pjcode', ''),
        response: validResponse,
        expected: null,
      },
      {
        name: 'request has a non-string pjcode',
        request: withValue('pjcode', 1),
        response: validResponse,
        expected: null,
      },
      {
        name: 'request has no projectItemId',
        request: withoutKey('projectItemId'),
        response: validResponse,
        expected: null,
      },
      {
        name: 'request has an empty projectItemId',
        request: withValue('projectItemId', ''),
        response: validResponse,
        expected: null,
      },
    ];
    for (const testCase of cases) {
      expect({
        name: testCase.name,
        actual: overlayCloseSuccessRead(testCase.request, testCase.response),
      }).toEqual({ name: testCase.name, actual: testCase.expected });
    }
  });
});

describe('overlayEntryClosedAtUpdate', () => {
  it('replaces only the closedAtMs of the entry at the key and returns the same object when no close time can be replaced', () => {
    const closed: ConsoleOverlay = {
      PVTI_1: {
        done: true,
        closedAtMs: 5000,
        status: { name: 'In Tmux by human', color: 'BLUE' },
        ts: 9000,
        mode: 'todo-by-human',
      },
      PVTI_2: { done: true, closedAtMs: 6000, ts: 6000, mode: 'prs' },
    };
    const closedAtUpdatedTo12000: ConsoleOverlay = {
      ...closed,
      PVTI_1: { ...closed.PVTI_1, closedAtMs: 12000 },
    };
    const withoutCloseTime: ConsoleOverlay = {
      PVTI_1: { done: true, ts: 9000, mode: 'todo-by-human' },
    };
    const withNaNCloseTime: ConsoleOverlay = {
      PVTI_1: {
        done: true,
        closedAtMs: Number.NaN,
        ts: 9000,
        mode: 'todo-by-human',
      },
    };
    const cases: {
      label: string;
      overlay: ConsoleOverlay;
      key: string;
      expected: ConsoleOverlay | null;
    }[] = [
      {
        label: 'a finite closedAtMs is replaced and every other entry is kept',
        overlay: closed,
        key: 'PVTI_1',
        expected: closedAtUpdatedTo12000,
      },
      {
        label: 'no entry at the key returns the same object',
        overlay: closed,
        key: 'PVTI_missing',
        expected: null,
      },
      {
        label: 'an entry without closedAtMs returns the same object',
        overlay: withoutCloseTime,
        key: 'PVTI_1',
        expected: null,
      },
      {
        label: 'an entry whose closedAtMs is NaN returns the same object',
        overlay: withNaNCloseTime,
        key: 'PVTI_1',
        expected: null,
      },
    ];
    for (const testCase of cases) {
      const actual = overlayEntryClosedAtUpdate(
        testCase.overlay,
        testCase.key,
        12000,
      );
      if (testCase.expected === null) {
        expect(actual).toBe(testCase.overlay);
      } else {
        expect(actual).not.toBe(testCase.overlay);
        expect(actual).toEqual(testCase.expected);
      }
    }
    expect(closed.PVTI_1.closedAtMs).toBe(5000);
  });
});

describe('overlayStatusSinceSnapshot', () => {
  const snapshotGeneratedAt = '2026-08-13T21:52:01.000Z';
  const snapshotEpochMs = Date.parse(snapshotGeneratedAt);
  const inTmuxByHuman: ConsoleOverlayStatus = {
    name: 'In Tmux by human',
    color: 'RED',
  };

  const overlayWithStatusAt = (epochMs: number): ConsoleOverlay => ({
    [overlayKeyForItem(item(1))]: {
      status: inTmuxByHuman,
      ts: epochMs,
      mode: 'todo-by-human',
    },
  });

  it('shows a status the owner set after the snapshot was generated', () => {
    expect(
      overlayStatusSinceSnapshot(
        overlayWithStatusAt(snapshotEpochMs + 1000),
        item(1),
        snapshotGeneratedAt,
      ),
    ).toEqual(inTmuxByHuman);
  });

  it('drops a status the snapshot already superseded', () => {
    expect(
      overlayStatusSinceSnapshot(
        overlayWithStatusAt(snapshotEpochMs - 1000),
        item(1),
        snapshotGeneratedAt,
      ),
    ).toBeNull();
  });

  it('drops every status when the snapshot time is unusable', () => {
    expect(
      overlayStatusSinceSnapshot(
        overlayWithStatusAt(snapshotEpochMs + 1000),
        item(1),
        null,
      ),
    ).toBeNull();
  });

  it('shows a status set at the exact moment the snapshot was generated', () => {
    expect(
      overlayStatusSinceSnapshot(
        overlayWithStatusAt(snapshotEpochMs),
        item(1),
        snapshotGeneratedAt,
      ),
    ).toEqual(inTmuxByHuman);
  });

  it('drops every status when the snapshot time cannot be parsed', () => {
    expect(
      overlayStatusSinceSnapshot(
        overlayWithStatusAt(snapshotEpochMs + 1000),
        item(1),
        'not a timestamp',
      ),
    ).toBeNull();
  });

  it('returns null when the item has no overlay entry', () => {
    expect(
      overlayStatusSinceSnapshot({}, item(1), snapshotGeneratedAt),
    ).toBeNull();
  });
});

describe('computeEffectiveOverlay', () => {
  const snapshotGeneratedAt = '2026-08-01T00:00:00.000Z';
  const snapshotGeneratedAtMs = Date.parse(snapshotGeneratedAt);

  const emptySnapshots = (): Record<
    ConsoleTabName,
    { items: ConsoleListItem[]; generatedAt: string } | null
  > => ({
    'workflow-blocker': null,
    prs: null,
    'failed-preparation': null,
    'todo-by-human': null,
    queued: null,
    stories: null,
  });

  const snapshotWith = (
    tab: ConsoleTabName,
    items: ConsoleListItem[],
  ): Record<
    ConsoleTabName,
    { items: ConsoleListItem[]; generatedAt: string } | null
  > => ({
    ...emptySnapshots(),
    [tab]: { items, generatedAt: snapshotGeneratedAt },
  });

  const tsBeforeSnapshot = snapshotGeneratedAtMs - 1000;
  const tsAfterSnapshot = snapshotGeneratedAtMs + 1000;

  const testCases: {
    name: string;
    overlay: ConsoleOverlay;
    snapshotsByTab: Record<
      ConsoleTabName,
      { items: ConsoleListItem[]; generatedAt: string } | null
    >;
    expected: ConsoleOverlay;
  }[] = [
    {
      name: 'removes a done entry when the item still appears in the matching tab snapshot and the entry predates the snapshot',
      overlay: { PVTI_1: { ts: tsBeforeSnapshot, mode: 'prs', done: true } },
      snapshotsByTab: snapshotWith('prs', [item(1)]),
      expected: {},
    },
    {
      name: 'keeps a done entry when the item no longer appears in the matching tab snapshot',
      overlay: { PVTI_1: { ts: tsBeforeSnapshot, mode: 'prs', done: true } },
      snapshotsByTab: snapshotWith('prs', []),
      expected: { PVTI_1: { ts: tsBeforeSnapshot, mode: 'prs', done: true } },
    },
    {
      name: 'keeps a done entry when the matching tab snapshot is null',
      overlay: { PVTI_1: { ts: tsBeforeSnapshot, mode: 'prs', done: true } },
      snapshotsByTab: emptySnapshots(),
      expected: { PVTI_1: { ts: tsBeforeSnapshot, mode: 'prs', done: true } },
    },
    {
      name: 'keeps an entry without a done flag even when the item appears in the matching tab snapshot',
      overlay: { PVTI_1: { ts: tsBeforeSnapshot, mode: 'prs' } },
      snapshotsByTab: snapshotWith('prs', [item(1)]),
      expected: { PVTI_1: { ts: tsBeforeSnapshot, mode: 'prs' } },
    },
    {
      name: 'keeps a done entry when the item appears in a different tab snapshot but not the matching one',
      overlay: { PVTI_1: { ts: tsBeforeSnapshot, mode: 'prs', done: true } },
      snapshotsByTab: {
        ...snapshotWith('prs', []),
        'todo-by-human': { items: [item(1)], generatedAt: snapshotGeneratedAt },
      },
      expected: { PVTI_1: { ts: tsBeforeSnapshot, mode: 'prs', done: true } },
    },
    {
      name: 'removes only the failed-action entry and keeps the succeeded entry when items have mixed outcomes',
      overlay: {
        PVTI_1: { ts: tsBeforeSnapshot, mode: 'prs', done: true },
        PVTI_2: { ts: tsBeforeSnapshot, mode: 'prs', done: true },
      },
      snapshotsByTab: snapshotWith('prs', [item(1)]),
      expected: { PVTI_2: { ts: tsBeforeSnapshot, mode: 'prs', done: true } },
    },
    {
      name: 'removes a done entry for a non-prs tab when the item still appears in that tab snapshot and the entry predates the snapshot',
      overlay: {
        PVTI_1: { ts: tsBeforeSnapshot, mode: 'todo-by-human', done: true },
      },
      snapshotsByTab: snapshotWith('todo-by-human', [item(1)]),
      expected: {},
    },
  ];

  test.each(testCases)('$name', ({ overlay, snapshotsByTab, expected }) => {
    expect(computeEffectiveOverlay(overlay, snapshotsByTab)).toEqual(expected);
  });

  it('keeps a done entry when the entry was set after the snapshot was generated (optimistic update)', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: { ts: tsAfterSnapshot, mode: 'prs', done: true },
    };
    expect(
      computeEffectiveOverlay(overlay, snapshotWith('prs', [item(1)])),
    ).toEqual(overlay);
  });

  it('keeps a done entry when the snapshot generatedAt cannot be parsed', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: { ts: tsBeforeSnapshot, mode: 'prs', done: true },
    };
    const snapshots = {
      ...emptySnapshots(),
      prs: { items: [item(1)], generatedAt: 'invalid' },
    };
    expect(computeEffectiveOverlay(overlay, snapshots)).toEqual(overlay);
  });

  it('keeps a pressed item while its persisted action is unsettled', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: { ts: tsBeforeSnapshot, mode: 'prs', done: true },
    };
    const computeWithUnsettledItems = computeEffectiveOverlay as unknown as (
      overlay: ConsoleOverlay,
      snapshots: Record<
        ConsoleTabName,
        { items: ConsoleListItem[]; generatedAt: string } | null
      >,
      unsettledItemKeys: ReadonlySet<string>,
    ) => ConsoleOverlay;

    expect(
      computeWithUnsettledItems(
        overlay,
        snapshotWith('prs', [item(1)]),
        new Set(['PVTI_1']),
      ),
    ).toEqual(overlay);
    expect(
      computeWithUnsettledItems(
        overlay,
        snapshotWith('prs', [item(1)]),
        new Set(),
      ),
    ).toEqual({});
  });

  it('restores a pressed item when undo removes its overlay entry', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: { ts: tsAfterSnapshot, mode: 'prs', done: true },
    };

    expect(removeOverlayEntry(overlay, 'PVTI_1')).toEqual({});
  });

  it('keeps a delivered item hidden when delivery stamps the overlay after the snapshot', () => {
    const overlay: ConsoleOverlay = {
      PVTI_1: { ts: tsAfterSnapshot, mode: 'prs', done: true },
    };

    expect(
      computeEffectiveOverlay(overlay, snapshotWith('prs', [item(1)])),
    ).toEqual(overlay);
  });

  it('uses the delivery timestamp and excludes definitively refused actions from unsettled items', () => {
    const pressedAt = Date.parse('2026-08-01T00:00:01.000Z');
    const deliveredAt = Date.parse('2026-08-01T00:00:08.000Z');
    const overlay = writeOverlayEntry(
      {},
      'PVTI_1',
      { done: true },
      'prs',
      pressedAt,
    );
    const deliveredOverlay = writeOverlayEntry(
      overlay,
      'PVTI_1',
      { done: true },
      'prs',
      deliveredAt,
    );
    const persistedActions = [
      {
        projectItemId: 'PVTI_1',
        failedReason: undefined,
        definitiveRefusal: false,
      },
      {
        projectItemId: 'PVTI_2',
        failedReason: 'rejected',
        definitiveRefusal: true,
      },
    ];
    const unsettledItemKeys = new Set(
      persistedActions
        .filter(
          (action) =>
            action.failedReason === undefined && !action.definitiveRefusal,
        )
        .map((action) => action.projectItemId),
    );
    localStorage.setItem(
      overlayStorageKey('acme'),
      JSON.stringify(deliveredOverlay),
    );
    const storedOverlay = JSON.parse(
      localStorage.getItem(overlayStorageKey('acme')) ?? '{}',
    ) as ConsoleOverlay;
    const computeWithUnsettledItems = computeEffectiveOverlay as unknown as (
      currentOverlay: ConsoleOverlay,
      currentSnapshots: Record<
        ConsoleTabName,
        { items: ConsoleListItem[]; generatedAt: string } | null
      >,
      currentUnsettledItemKeys: ReadonlySet<string>,
    ) => ConsoleOverlay;

    expect(storedOverlay.PVTI_1?.ts).toBeGreaterThanOrEqual(deliveredAt);
    expect(
      computeWithUnsettledItems(
        storedOverlay,
        snapshotWith('prs', [item(1)]),
        unsettledItemKeys,
      ),
    ).toEqual(storedOverlay);
    expect(removeOverlayEntry(storedOverlay, 'PVTI_1')).toEqual({});
    expect(unsettledItemKeys.has('PVTI_2')).toBe(false);
  });
});
