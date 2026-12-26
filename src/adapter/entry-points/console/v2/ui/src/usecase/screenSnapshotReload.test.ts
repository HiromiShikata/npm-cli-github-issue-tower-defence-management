import { describe, expect, it } from 'vitest';
import { createInMemoryClock } from './inMemoryClock';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import { screenSnapshotReload } from './screenSnapshotReload';

const project = { pjcode: 'p', name: 'P', githubProjectUrl: 'u' };
const item = {
  projectItemId: 'i',
  kind: 'Issue' as const,
  number: 1,
  title: 'I',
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
describe('screenSnapshotReload', () => {
  it('rebuilds latest local data, overlays pending operations, advances Reload, and saves', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock();
    await localStore.projectRepository.save(project);
    await localStore.projectItemRepository.replaceAll('p', [item]);
    await localStore.pendingOperationRepository.save('p', {
      operationId: 'rejected',
      kind: 'Status',
      projectItemId: 'i',
      value: { statusName: 'Done', commentBody: null },
      state: 'Rejected',
      attemptCount: 1,
      rejectionReason: 'invalid',
      createdAt: clock.now(),
    });
    const result = await screenSnapshotReload({ localStore, clock })({
      pjcode: 'p',
      screenUrl: '/p',
    });
    expect(result).toMatchObject({
      kind: 'reloaded',
      screen: {
        snapshot: { screenUrl: '/p', revision: 0 },
        items: [{ status: 'old' }],
        rejectedOperationCount: 1,
      },
    });
    expect(await localStore.screenSnapshotRepository.load('/p')).toEqual(
      (result as { screen: unknown }).screen,
    );
  });
  it('returns projectNotCached and saves no screen', async () => {
    const localStore = createInMemoryLocalStore();
    expect(
      await screenSnapshotReload({ localStore, clock: createInMemoryClock() })({
        pjcode: 'p',
        screenUrl: '/p',
      }),
    ).toEqual({ kind: 'projectNotCached', pjcode: 'p' });
    expect(
      await localStore.screenSnapshotRepository.load('/p'),
    ).toBeUndefined();
  });
  it('propagates a project repository load error', async () => {
    const localStore = createInMemoryLocalStore();
    localStore.projectRepository.load = async () => {
      throw new Error('load failed');
    };
    await expect(
      screenSnapshotReload({ localStore, clock: createInMemoryClock() })({
        pjcode: 'p',
        screenUrl: '/p',
      }),
    ).rejects.toThrow('load failed');
  });
});
