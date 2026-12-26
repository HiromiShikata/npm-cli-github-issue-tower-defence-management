import { describe, expect, it } from 'vitest';
import { createInMemoryClock } from './inMemoryClock';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import { screenDataReadLatest } from './screenDataReadLatest';

const project = { pjcode: 'p', name: 'P', githubProjectUrl: 'u' };
describe('screenDataReadLatest', () => {
  it('pins latest local revision, builds latest data, and saves the frozen screen', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock();
    await localStore.projectRepository.save(project);
    await localStore.syncCursorRepository.save({
      pjcode: 'p',
      revision: 7,
      lastFullSyncAt: null,
    });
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
    const result = await screenDataReadLatest({ localStore, clock })({
      pjcode: 'p',
      screenUrl: '/destination',
    });
    expect(result.kind).toBe('read');
    expect(
      (result as { screen: { snapshot: unknown; project: unknown } }).screen,
    ).toMatchObject({
      snapshot: {
        screenUrl: '/destination',
        revision: 7,
        pinnedAt: clock.now(),
      },
      project,
      rejectedOperationCount: 1,
    });
    expect(
      await localStore.screenSnapshotRepository.load('/destination'),
    ).toEqual((result as { screen: unknown }).screen);
  });
  it('returns projectNotCached and saves no screen', async () => {
    const localStore = createInMemoryLocalStore();
    expect(
      await screenDataReadLatest({ localStore, clock: createInMemoryClock() })({
        pjcode: 'p',
        screenUrl: '/x',
      }),
    ).toEqual({ kind: 'projectNotCached', pjcode: 'p' });
    expect(
      await localStore.screenSnapshotRepository.load('/x'),
    ).toBeUndefined();
  });
  it('propagates a project repository load error', async () => {
    const localStore = createInMemoryLocalStore();
    localStore.projectRepository.load = async () => {
      throw new Error('load failed');
    };
    await expect(
      screenDataReadLatest({ localStore, clock: createInMemoryClock() })({
        pjcode: 'p',
        screenUrl: '/x',
      }),
    ).rejects.toThrow('load failed');
  });
});
