import { describe, expect, it } from 'vitest';
import { createInMemoryClock } from './inMemoryClock';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import { pendingOperationCreate } from './pendingOperationCreate';

const project = {
  pjcode: 'p',
  name: 'Project',
  githubProjectUrl: 'https://example.test/p',
};
const item = {
  projectItemId: 'item-1',
  kind: 'Issue' as const,
  number: 1,
  title: 'Item',
  status: 'old',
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
};
const draft = {
  operationId: 'operation-1',
  kind: 'Status' as const,
  projectItemId: 'item-1',
  value: { statusName: 'new', commentBody: null },
};
describe('pendingOperationCreate', () => {
  it('creates an operation with a null rejection time and queued state', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock();
    await localStore.projectRepository.save(project);
    await localStore.projectItemRepository.replaceAll('p', [item]);

    await pendingOperationCreate({ localStore, clock })({
      pjcode: 'p',
      screenUrl: '/p',
      draft,
    });

    expect(
      await localStore.pendingOperationRepository.find('p', draft.operationId),
    ).toMatchObject({
      rejectedAt: null,
      state: 'Queued',
    });
  });

  it('saves a queued operation and returns an overlaid advanced screen', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock();
    await localStore.projectRepository.save(project);
    await localStore.projectItemRepository.replaceAll('p', [item]);
    await localStore.pendingOperationRepository.save('p', {
      operationId: 'rejected',
      kind: 'Status',
      projectItemId: 'item-1',
      value: { statusName: 'Done', commentBody: null },
      state: 'Rejected',
      attemptCount: 1,
      rejectionReason: 'invalid',
      createdAt: clock.now(),
    });
    const result = await pendingOperationCreate({ localStore, clock })({
      pjcode: 'p',
      screenUrl: '/p',
      draft,
    });
    expect(result).toMatchObject({
      kind: 'created',
      screen: {
        snapshot: { screenUrl: '/p', revision: 0 },
        items: [{ status: 'new' }],
        rejectedOperationCount: 1,
      },
    });
    expect(
      await localStore.pendingOperationRepository.find('p', draft.operationId),
    ).toMatchObject({
      state: 'Queued',
      attemptCount: 0,
      rejectionReason: null,
      createdAt: clock.now(),
    });
    expect(await localStore.screenSnapshotRepository.load('/p')).toEqual(
      (result as { screen: unknown }).screen,
    );
  });
  it('returns duplicateOperationId and does not replace the existing operation', async () => {
    const localStore = createInMemoryLocalStore();
    const existing = {
      ...draft,
      state: 'Rejected' as const,
      attemptCount: 3,
      rejectionReason: 'old',
      createdAt: new Date('2026-12-24T00:00:00Z'),
    };
    await localStore.pendingOperationRepository.save('p', existing);
    const result = await pendingOperationCreate({
      localStore,
      clock: createInMemoryClock(),
    })({ pjcode: 'p', screenUrl: '/p', draft });
    expect(result).toEqual({
      kind: 'duplicateOperationId',
      operationId: draft.operationId,
    });
    expect(
      await localStore.pendingOperationRepository.find('p', draft.operationId),
    ).toEqual(existing);
  });
  it('returns projectNotCached and saves no operation or screen', async () => {
    const localStore = createInMemoryLocalStore();
    const result = await pendingOperationCreate({
      localStore,
      clock: createInMemoryClock(),
    })({ pjcode: 'p', screenUrl: '/p', draft });
    expect(result).toEqual({ kind: 'projectNotCached', pjcode: 'p' });
    expect(
      await localStore.pendingOperationRepository.listByProject('p'),
    ).toEqual([]);
    expect(
      await localStore.screenSnapshotRepository.load('/p'),
    ).toBeUndefined();
  });
  it('propagates a pending-operation repository save error', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.projectRepository.save(project);
    localStore.pendingOperationRepository.save = async () => {
      throw new Error('save failed');
    };
    await expect(
      pendingOperationCreate({ localStore, clock: createInMemoryClock() })({
        pjcode: 'p',
        screenUrl: '/p',
        draft,
      }),
    ).rejects.toThrow('save failed');
  });
});
