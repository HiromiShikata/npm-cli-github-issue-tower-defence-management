import { describe, expect, it } from 'vitest';
import type { ProjectOrItemPendingOperation } from './PendingOperation';
import type {
  ProjectPreparationLimit,
  ProjectPreparationLimitList,
} from './ProjectPreparationLimit';
import {
  isProjectPreparationLimitListSyncDue,
  overlayProjectPreparationLimit,
  parseProjectPreparationLimitInput,
} from './ProjectPreparationLimit';

describe('ProjectPreparationLimit', () => {
  it('parses preparation limit input using the modal rules', () => {
    const cases: Array<{
      text: string;
      expected:
        | { kind: 'empty' }
        | { kind: 'count'; maximumPreparingIssuesCount: number }
        | { kind: 'invalid' };
    }> = [
      { text: '', expected: { kind: 'empty' } },
      {
        text: '0',
        expected: { kind: 'count', maximumPreparingIssuesCount: 0 },
      },
      {
        text: '7',
        expected: { kind: 'count', maximumPreparingIssuesCount: 7 },
      },
      {
        text: '999',
        expected: { kind: 'count', maximumPreparingIssuesCount: 999 },
      },
      { text: '1000', expected: { kind: 'invalid' } },
      {
        text: '01',
        expected: { kind: 'count', maximumPreparingIssuesCount: 1 },
      },
      { text: '-1', expected: { kind: 'invalid' } },
      { text: '1.5', expected: { kind: 'invalid' } },
      { text: ' 1', expected: { kind: 'invalid' } },
      { text: 'one', expected: { kind: 'invalid' } },
    ];

    for (const testCase of cases) {
      expect(parseProjectPreparationLimitInput(testCase.text)).toEqual(
        testCase.expected,
      );
    }
  });

  it('overlays the latest queued or sending project operation', () => {
    const limit: ProjectPreparationLimit = {
      pjcode: 'owner/repository',
      repositoryNameWithOwner: 'owner/repository',
      maximumPreparingIssuesCount: 2,
    };
    const operation = (
      operationId: string,
      createdAt: string,
      state: 'Queued' | 'Sending' | 'Rejected',
      maximumPreparingIssuesCount: number,
    ): ProjectOrItemPendingOperation => ({
      operationId,
      kind: 'ProjectMaximumPreparingIssues',
      projectItemId: null,
      value: { maximumPreparingIssuesCount },
      state,
      attemptCount: 0,
      rejectionReason: state === 'Rejected' ? 'rejected' : null,
      createdAt: new Date(createdAt),
    });
    const cases: Array<{
      operations: ProjectOrItemPendingOperation[];
      expectedCount: number;
    }> = [
      { operations: [], expectedCount: 2 },
      {
        operations: [operation('queued', '2026-12-24T00:00:00Z', 'Queued', 3)],
        expectedCount: 3,
      },
      {
        operations: [
          operation('sending', '2026-12-24T00:01:00Z', 'Sending', 4),
        ],
        expectedCount: 4,
      },
      {
        operations: [
          operation('rejected', '2026-12-24T00:02:00Z', 'Rejected', 5),
        ],
        expectedCount: 2,
      },
      {
        operations: [
          operation('newer', '2026-12-24T00:02:00Z', 'Queued', 6),
          operation('older', '2026-12-24T00:01:00Z', 'Sending', 7),
        ],
        expectedCount: 6,
      },
      {
        operations: [
          operation('operation-b', '2026-12-24T00:03:00Z', 'Queued', 8),
          operation('operation-a', '2026-12-24T00:03:00Z', 'Sending', 9),
        ],
        expectedCount: 8,
      },
      {
        operations: [
          operation('operation-a', '2026-12-24T00:03:00Z', 'Queued', 9),
          operation('operation-b', '2026-12-24T00:03:00Z', 'Sending', 8),
        ],
        expectedCount: 8,
      },
    ];

    for (const testCase of cases) {
      expect(
        overlayProjectPreparationLimit(limit, testCase.operations),
      ).toMatchObject({
        ...limit,
        maximumPreparingIssuesCount: testCase.expectedCount,
      });
    }
  });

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
