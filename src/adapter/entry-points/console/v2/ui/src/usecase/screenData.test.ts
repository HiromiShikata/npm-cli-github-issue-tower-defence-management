import { describe, expect, it } from 'vitest';
import type { PendingOperation } from '../domain/PendingOperation';
import type { ProjectItem } from '../domain/ProjectItem';
import { screenDataBuild } from './screenData';

const item = (id: string, status: string): ProjectItem => ({
  projectItemId: id,
  kind: 'Issue',
  number: 1,
  title: id,
  status,
  storyOptionId: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: new Date('2026-12-24T00:00:00Z'),
  isClosed: false,
  assigneeLogins: [],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
});
const operation = (
  operationId: string,
  state: PendingOperation['state'],
  status: string,
): PendingOperation => ({
  operationId,
  kind: 'Status',
  projectItemId: 'item-1',
  value: { statusName: status, commentBody: null },
  state,
  attemptCount: 0,
  rejectionReason: state === 'Rejected' ? 'no' : null,
  createdAt: new Date('2026-12-24T00:00:00Z'),
});
describe('screenDataBuild', () => {
  it.each([
    { states: ['Queued'] as const, expected: 'queued' },
    { states: ['Sending'] as const, expected: 'sending' },
    { states: ['Rejected'] as const, expected: 'server' },
    { states: ['Queued', 'Sending', 'Rejected'] as const, expected: 'sending' },
  ])('applies overlay rule for $states', ({ states, expected }) => {
    const screen = screenDataBuild(
      {
        screenUrl: '/x',
        revision: 3,
        pinnedAt: new Date('2026-12-24T00:00:00Z'),
      },
      { pjcode: 'p', name: 'P', githubProjectUrl: 'u' },
      [],
      [item('item-1', 'server'), item('item-2', 'other')],
      states.map((state, index) =>
        operation(String(index), state, state.toLowerCase()),
      ),
    );
    expect(screen.items).toEqual([
      item('item-1', expected),
      item('item-2', 'other'),
    ]);
    expect(screen.rejectedOperationCount).toBe(
      states.filter((state) => state === 'Rejected').length,
    );
  });
  it('returns the supplied snapshot, project, and stories unchanged', () => {
    const snapshot = {
      screenUrl: '/x',
      revision: 3,
      pinnedAt: new Date('2026-12-24T00:00:00Z'),
    };
    const project = { pjcode: 'p', name: 'P', githubProjectUrl: 'u' };
    const stories = [
      {
        storyOptionId: 's',
        name: 'Story',
        color: '#fff',
        description: 'D',
        order: 1,
      },
    ];
    const result = screenDataBuild(snapshot, project, stories, [], []);
    expect(result.snapshot).toBe(snapshot);
    expect(result.project).toBe(project);
    expect(result.stories).toBe(stories);
  });
  it('counts a rejected ReviewComment operation', () => {
    const result = screenDataBuild(
      {
        screenUrl: '/x',
        revision: 3,
        pinnedAt: new Date('2026-12-24T00:00:00Z'),
      },
      { pjcode: 'p', name: 'P', githubProjectUrl: 'u' },
      [],
      [],
      [
        {
          operationId: 'review-comment',
          projectItemId: 'item-1',
          kind: 'ReviewComment',
          value: { path: 'src/a.ts', line: 2, side: 'RIGHT', body: 'rejected' },
          state: 'Rejected',
          attemptCount: 1,
          rejectionReason: 'no',
          createdAt: new Date(0),
        },
      ],
    );
    expect(result.rejectedOperationCount).toBe(1);
  });
});
