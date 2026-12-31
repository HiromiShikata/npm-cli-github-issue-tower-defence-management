import { describe, expect, it } from 'vitest';
import { createInMemoryClock } from './inMemoryClock';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import { pendingOperationDelete } from './pendingOperationDelete';
import { pendingOperationRejectedCountRead } from './pendingOperationRejectedCountRead';
import { pendingOperationUpdate } from './pendingOperationUpdate';
import { rejectedOperationListRead } from './rejectedOperationListRead';

const project = {
  pjcode: 'p',
  name: 'Project name',
  githubProjectUrl: 'https://github.com/example/project',
};

const item = {
  projectItemId: 'item-1',
  kind: 'Issue' as const,
  number: 42,
  title: 'Item title',
  status: 'Todo',
  storyOptionId: 'story-1',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: new Date('2026-12-24T00:00:00Z'),
  isClosed: false,
  assigneeLogins: [],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
};

const story = {
  storyOptionId: 'story-1',
  name: 'Story name',
  color: 'BLUE',
  description: 'Story description',
  order: 0,
};

const operation = (
  operationId: string,
  state: 'Rejected' | 'Queued' | 'Sending',
  rejectedAt: Date | null,
  target: 'item' | 'story' | 'project',
  rejectionReason: string | null,
) =>
  target === 'item'
    ? {
        operationId,
        kind: 'Status' as const,
        projectItemId: 'item-1',
        value: { statusName: 'Done', commentBody: null },
        state,
        attemptCount: 1,
        rejectionReason,
        rejectedAt,
        createdAt: new Date('2026-12-24T00:00:00Z'),
      }
    : target === 'story'
      ? {
          operationId,
          kind: 'DeleteStory' as const,
          projectItemId: null,
          value: { storyOptionId: 'story-1' },
          state,
          attemptCount: 1,
          rejectionReason,
          rejectedAt,
          createdAt: new Date('2026-12-24T00:00:00Z'),
        }
      : {
          operationId,
          kind: 'Timer' as const,
          projectItemId: null,
          value: { durationSeconds: 60 },
          state,
          attemptCount: 1,
          rejectionReason,
          rejectedAt,
          createdAt: new Date('2026-12-24T00:00:00Z'),
        };

const listCases = [
  {
    name: 'lists rejected item and project operations in failure order',
    operations: [
      operation(
        'operation-b',
        'Rejected',
        new Date('2026-12-24T01:00:00Z'),
        'story',
        'story failed',
      ),
      operation(
        'operation-a',
        'Rejected',
        new Date('2026-12-24T01:00:00Z'),
        'item',
        null,
      ),
      operation(
        'operation-c',
        'Rejected',
        new Date('2026-12-24T02:00:00Z'),
        'project',
        'project failed',
      ),
      operation('operation-queued', 'Queued', null, 'item', null),
      operation('operation-sending', 'Sending', null, 'item', 'not shown'),
    ],
    expected: [
      {
        operationId: 'operation-a',
        kind: 'Status',
        targetLabel: '#42 Item title',
        reason: null,
        failedAt: new Date('2026-12-24T01:00:00Z'),
      },
      {
        operationId: 'operation-b',
        kind: 'DeleteStory',
        targetLabel: 'Story name',
        reason: 'story failed',
        failedAt: new Date('2026-12-24T01:00:00Z'),
      },
      {
        operationId: 'operation-c',
        kind: 'Timer',
        targetLabel: 'Project name',
        reason: 'project failed',
        failedAt: new Date('2026-12-24T02:00:00Z'),
      },
    ],
  },
  {
    name: 'returns an empty list for an empty project',
    operations: [],
    expected: [],
  },
  {
    name: 'preserves null reason and failure time',
    operations: [operation('operation-null', 'Rejected', null, 'item', null)],
    expected: [
      {
        operationId: 'operation-null',
        kind: 'Status',
        targetLabel: '#42 Item title',
        reason: null,
        failedAt: null,
      },
    ],
  },
] as const;

describe('rejectedOperationListRead', () => {
  it.each(listCases)('$name', async ({ operations, expected }) => {
    const localStore = createInMemoryLocalStore();
    await localStore.projectRepository.save(project);
    await localStore.storyRepository.replaceAll('p', [story]);
    await localStore.projectItemRepository.replaceAll('p', [item]);
    for (const pendingOperation of operations)
      await localStore.pendingOperationRepository.save('p', pendingOperation);

    expect(await rejectedOperationListRead({ localStore })('p')).toEqual(
      expected,
    );
  });

  it('removes a resent rejected operation from the list and count', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock();
    await localStore.projectRepository.save(project);
    await localStore.projectItemRepository.replaceAll('p', [item]);
    await localStore.pendingOperationRepository.save(
      'p',
      operation(
        'operation-1',
        'Rejected',
        new Date('2026-12-24T01:00:00Z'),
        'item',
        'failed',
      ),
    );
    await pendingOperationUpdate({ localStore, clock })({
      pjcode: 'p',
      operationId: 'operation-1',
      screenUrl: '/p',
    });

    expect(await rejectedOperationListRead({ localStore })('p')).toEqual([]);
    expect(await pendingOperationRejectedCountRead({ localStore })('p')).toBe(
      0,
    );
  });

  it('removes a discarded rejected operation from the list and store', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock();
    await localStore.projectRepository.save(project);
    await localStore.projectItemRepository.replaceAll('p', [item]);
    await localStore.pendingOperationRepository.save(
      'p',
      operation(
        'operation-1',
        'Rejected',
        new Date('2026-12-24T01:00:00Z'),
        'item',
        'failed',
      ),
    );
    await pendingOperationDelete({ localStore, clock })({
      pjcode: 'p',
      operationId: 'operation-1',
      screenUrl: '/p',
    });

    expect(await rejectedOperationListRead({ localStore })('p')).toEqual([]);
    expect(
      await localStore.pendingOperationRepository.find('p', 'operation-1'),
    ).toBeUndefined();
  });
});
