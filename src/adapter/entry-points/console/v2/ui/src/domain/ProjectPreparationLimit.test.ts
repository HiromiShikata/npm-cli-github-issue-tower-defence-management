import { describe, expect, it } from 'vitest';
import type { PendingOperation } from './PendingOperation';
import type {
  ProjectPreparationLimit,
  ProjectPreparationLimitList,
} from './ProjectPreparationLimit';
import {
  isProjectPreparationLimitListSyncDue,
  overlayProjectPreparationLimitWithPendingOperations,
} from './ProjectPreparationLimit';

const projectMaximumPreparingIssuesOperation = (
  operationId: string,
  state: PendingOperation['state'],
  createdAt: string,
  maximumPreparingIssuesCount: number,
): PendingOperation => ({
  operationId,
  projectItemId: 'project-item-1',
  kind: 'ProjectMaximumPreparingIssues',
  value: { maximumPreparingIssuesCount },
  state,
  attemptCount: 0,
  rejectionReason: null,
  createdAt: new Date(createdAt),
});

const statusOperation: PendingOperation = {
  operationId: 'status',
  projectItemId: 'project-item-1',
  kind: 'Status',
  value: { statusName: 'Preparation', commentBody: null },
  state: 'Queued',
  attemptCount: 0,
  rejectionReason: null,
  createdAt: new Date('2026-12-24T00:00:00Z'),
};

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

  it('overlays the newest queued or sending operation and ignores other operations', () => {
    const limit: ProjectPreparationLimit = {
      pjcode: 'demo',
      maximumPreparingIssuesCount: 3,
    };
    const cases: Array<{
      pendingOperations: PendingOperation[];
      expected: ProjectPreparationLimit;
    }> = [
      {
        pendingOperations: [],
        expected: limit,
      },
      {
        pendingOperations: [
          projectMaximumPreparingIssuesOperation(
            'queued',
            'Queued',
            '2026-12-24T01:00:00Z',
            5,
          ),
        ],
        expected: { ...limit, maximumPreparingIssuesCount: 5 },
      },
      {
        pendingOperations: [
          projectMaximumPreparingIssuesOperation(
            'sending',
            'Sending',
            '2026-12-24T01:00:00Z',
            7,
          ),
        ],
        expected: { ...limit, maximumPreparingIssuesCount: 7 },
      },
      {
        pendingOperations: [
          projectMaximumPreparingIssuesOperation(
            'rejected',
            'Rejected',
            '2026-12-24T03:00:00Z',
            9,
          ),
          statusOperation,
        ],
        expected: limit,
      },
      {
        pendingOperations: [
          projectMaximumPreparingIssuesOperation(
            'newest',
            'Queued',
            '2026-12-24T03:00:00Z',
            11,
          ),
          projectMaximumPreparingIssuesOperation(
            'oldest',
            'Sending',
            '2026-12-24T01:00:00Z',
            13,
          ),
        ],
        expected: { ...limit, maximumPreparingIssuesCount: 11 },
      },
      {
        pendingOperations: [
          projectMaximumPreparingIssuesOperation(
            'oldest',
            'Sending',
            '2026-12-24T01:00:00Z',
            13,
          ),
          projectMaximumPreparingIssuesOperation(
            'newest',
            'Queued',
            '2026-12-24T03:00:00Z',
            11,
          ),
        ],
        expected: { ...limit, maximumPreparingIssuesCount: 11 },
      },
    ];

    for (const testCase of cases) {
      expect(
        overlayProjectPreparationLimitWithPendingOperations(
          limit,
          testCase.pendingOperations,
        ),
      ).toEqual(testCase.expected);
    }
  });
});
