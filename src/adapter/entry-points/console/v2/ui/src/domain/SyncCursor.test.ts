import { describe, expect, it } from 'vitest';
import type { SyncCursor } from './SyncCursor';
import { FULL_SYNC_INTERVAL_MS, isSyncCursorFullSyncDue } from './SyncCursor';

describe('SyncCursor', () => {
  it('uses the hourly interval and treats null or elapsed interval as due', () => {
    const now = new Date('2026-12-24T02:00:00Z');
    const cases: Array<{ cursor: SyncCursor; expected: boolean }> = [
      {
        cursor: { pjcode: 'demo', revision: 1, lastFullSyncAt: null },
        expected: true,
      },
      {
        cursor: {
          pjcode: 'demo',
          revision: 1,
          lastFullSyncAt: new Date('2026-12-24T01:00:00Z'),
        },
        expected: true,
      },
      {
        cursor: {
          pjcode: 'demo',
          revision: 1,
          lastFullSyncAt: new Date('2026-12-24T01:00:00.001Z'),
        },
        expected: false,
      },
      {
        cursor: {
          pjcode: 'demo',
          revision: 1,
          lastFullSyncAt: new Date('2026-12-24T02:00:00Z'),
        },
        expected: false,
      },
    ];
    expect(FULL_SYNC_INTERVAL_MS).toBe(3_600_000);
    for (const testCase of cases) {
      expect(isSyncCursorFullSyncDue(testCase.cursor, now)).toBe(
        testCase.expected,
      );
    }
  });
});
