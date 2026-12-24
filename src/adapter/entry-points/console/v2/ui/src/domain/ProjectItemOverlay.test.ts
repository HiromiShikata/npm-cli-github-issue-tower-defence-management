import { describe, expect, it } from 'vitest';
import type {
  PendingOperation,
  ProjectItemFieldChange,
} from './PendingOperation';
import type { ProjectItem } from './ProjectItem';
import {
  applyProjectItemFieldChange,
  overlayProjectItemWithPendingOperations,
} from './ProjectItemOverlay';

const item: ProjectItem = {
  projectItemId: 'item-1',
  kind: 'Issue',
  number: 10,
  title: 'Task',
  status: 'Todo by human',
  storyOptionId: 'story-1',
  agent: 'agent-a',
  nextActionDate: new Date('2026-12-25T00:00:00Z'),
  nextActionHour: 9,
  updatedAt: new Date('2026-12-24T00:00:00Z'),
  isClosed: false,
  assigneeLogins: ['owner'],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
};

const operation = (
  operationId: string,
  change: ProjectItemFieldChange,
  state: PendingOperation['state'] = 'Queued',
): PendingOperation => ({
  operationId,
  kind: 'SetStatus',
  projectItemId: 'item-1',
  change,
  state,
  attemptCount: 0,
  rejectionReason: null,
  createdAt: new Date('2026-12-24T00:00:00Z'),
});

describe('ProjectItemOverlay', () => {
  it('applies each supported field change without changing unrelated fields', () => {
    const cases: Array<{
      change: ProjectItemFieldChange;
      expected: ProjectItem;
    }> = [
      {
        change: { field: 'status', status: 'Awaiting Owner' },
        expected: { ...item, status: 'Awaiting Owner' },
      },
      {
        change: { field: 'storyOptionId', storyOptionId: null },
        expected: { ...item, storyOptionId: null },
      },
      {
        change: { field: 'agent', agent: null },
        expected: { ...item, agent: null },
      },
      {
        change: { field: 'nextActionDate', nextActionDate: null },
        expected: { ...item, nextActionDate: null },
      },
      {
        change: { field: 'nextActionHour', nextActionHour: null },
        expected: { ...item, nextActionHour: null },
      },
      {
        change: { field: 'isClosed', isClosed: true },
        expected: { ...item, isClosed: true },
      },
    ];
    for (const testCase of cases) {
      expect(applyProjectItemFieldChange(item, testCase.change)).toEqual(
        testCase.expected,
      );
    }
  });

  it('overlays matching operations in order and includes every pending state', () => {
    const pending = [
      operation('one', { field: 'status', status: 'Preparation' }, 'Queued'),
      operation('other-item', { field: 'status', status: 'Ignored' }),
      {
        ...operation('two', { field: 'status', status: 'Awaiting Owner' }),
        state: 'Sending' as const,
      },
      {
        ...operation('three', { field: 'agent', agent: 'agent-b' }),
        state: 'Rejected' as const,
      },
    ];
    expect(overlayProjectItemWithPendingOperations(item, pending)).toEqual({
      ...item,
      status: 'Awaiting Owner',
      agent: 'agent-b',
    });
  });

  it('returns an equivalent item and does not mutate the server item', () => {
    const before = structuredClone(item);
    const result = overlayProjectItemWithPendingOperations(item, []);
    expect(result).toEqual(item);
    expect(item).toEqual(before);
  });
});
