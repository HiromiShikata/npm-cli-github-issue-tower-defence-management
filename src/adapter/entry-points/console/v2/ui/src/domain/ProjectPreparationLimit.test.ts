import { describe, expect, it } from 'vitest';
import type { ProjectPreparationLimitList } from './ProjectPreparationLimit';
import { isProjectPreparationLimitListSyncDue } from './ProjectPreparationLimit';

describe('ProjectPreparationLimit', () => {
  it('treats a missing or hourly-old list as due', () => {
    const now = new Date('2026-12-24T02:00:00Z');
    const cases: Array<{
      list: ProjectPreparationLimitList | null;
      expected: boolean;
    }> = [
      { list: null, expected: true },
      {
        list: {
          projects: [],
          syncedAt: new Date('2026-12-24T01:00:00Z'),
        },
        expected: true,
      },
      {
        list: {
          projects: [],
          syncedAt: new Date('2026-12-24T01:00:00.001Z'),
        },
        expected: false,
      },
      {
        list: {
          projects: [],
          syncedAt: new Date('2026-12-24T02:00:00Z'),
        },
        expected: false,
      },
    ];

    for (const testCase of cases) {
      expect(isProjectPreparationLimitListSyncDue(testCase.list, now)).toBe(
        testCase.expected,
      );
    }
  });
});
