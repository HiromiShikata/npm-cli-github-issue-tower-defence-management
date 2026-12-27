import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PendingOperation } from '../../domain/PendingOperation';
import type { ProjectItem } from '../../domain/ProjectItem';
import type { PendingOperationValueOperation } from '../../usecase/adapter-interface/localPendingOperationRepository';
import { createInMemoryClock } from '../../usecase/inMemoryClock';
import { pendingOperationCreate } from '../../usecase/pendingOperationCreate';
import { pendingOperationDelete } from '../../usecase/pendingOperationDelete';
import { pendingOperationUpdate } from '../../usecase/pendingOperationUpdate';
import type { RejectedOperationCountState } from '../../usecase/rejectedOperationCountState';
import { screenSnapshotRead } from '../../usecase/screenSnapshotRead';
import { screenSnapshotReload } from '../../usecase/screenSnapshotReload';
import { dexieOpenLocalStore } from './dexieLocalStore';
import { rejectedOperationCountWatch } from './rejectedOperationCountWatch';

const project = {
  pjcode: 'project-a',
  name: 'Project A',
  githubProjectUrl: 'https://github.com/example/project-a',
};
const item: ProjectItem = {
  projectItemId: 'item-a',
  kind: 'Issue',
  number: 1,
  title: 'Item A',
  status: 'Preparation',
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
const operation = (
  operationId: string,
  state: PendingOperation['state'],
): PendingOperationValueOperation => ({
  operationId,
  kind: 'Status',
  projectItemId: 'item-a',
  value: { statusName: 'Preparation', commentBody: null },
  state,
  attemptCount: 0,
  rejectionReason: state === 'Rejected' ? 'invalid' : null,
  createdAt: new Date('2026-12-24T00:00:00Z'),
});

const setupStore = async () => {
  const store = await dexieOpenLocalStore({ indexedDB: new IDBFactory() });
  await store.repositories.projectRepository.save(project);
  await store.repositories.projectItemRepository.replaceAll('project-a', [
    item,
  ]);
  return store;
};

const waitForEmissionCount = async (
  emissions: unknown[],
  count: number,
): Promise<void> => {
  await vi.waitFor(() => expect(emissions).toHaveLength(count));
};

const stores: Array<Awaited<ReturnType<typeof dexieOpenLocalStore>>> = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

describe('rejectedOperationCountWatch', () => {
  it('does not emit when an operation becomes Rejected without a screen save', async () => {
    const store = await setupStore();
    stores.push(store);
    const clock = createInMemoryClock();
    const emissions: unknown[] = [];
    const stop = rejectedOperationCountWatch({
      localStore: store.repositories,
      clock,
      pjcode: 'project-a',
      screenUrl: '/project-a/queued',
      onChange: (state: RejectedOperationCountState) => emissions.push(state),
    });

    await waitForEmissionCount(emissions, 1);
    await store.repositories.pendingOperationRepository.save(
      'project-a',
      operation('rejected-1', 'Rejected'),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(emissions).toHaveLength(1);
    stop();
  });

  it('emits the new count after a submit saves the same screen', async () => {
    const store = await setupStore();
    stores.push(store);
    const clock = createInMemoryClock();
    const emissions: unknown[] = [];
    const stop = rejectedOperationCountWatch({
      localStore: store.repositories,
      clock,
      pjcode: 'project-a',
      screenUrl: '/project-a/queued',
      onChange: (state: RejectedOperationCountState) => emissions.push(state),
    });
    await waitForEmissionCount(emissions, 1);
    await store.repositories.pendingOperationRepository.save(
      'project-a',
      operation('rejected-1', 'Rejected'),
    );

    await pendingOperationCreate({ localStore: store.repositories, clock })({
      pjcode: 'project-a',
      screenUrl: '/project-a/queued',
      draft: {
        operationId: 'queued-1',
        kind: 'Status',
        projectItemId: 'item-a',
        value: { statusName: 'Done', commentBody: null },
      },
    });

    await waitForEmissionCount(emissions, 2);
    expect(emissions[1]).toEqual({ kind: 'counted', count: 1 });
    stop();
  });

  it.each([
    ['resend', pendingOperationUpdate],
    ['cancel', pendingOperationDelete],
  ] as const)(
    'emits the new count after %s saves the same screen',
    async (_, submit) => {
      const store = await setupStore();
      stores.push(store);
      const clock = createInMemoryClock();
      await store.repositories.pendingOperationRepository.save(
        'project-a',
        operation('rejected-1', 'Rejected'),
      );
      const emissions: unknown[] = [];
      const stop = rejectedOperationCountWatch({
        localStore: store.repositories,
        clock,
        pjcode: 'project-a',
        screenUrl: '/project-a/queued',
        onChange: (state: RejectedOperationCountState) => emissions.push(state),
      });
      await waitForEmissionCount(emissions, 1);
      const result = await submit({
        localStore: store.repositories,
        clock,
      })({
        pjcode: 'project-a',
        operationId: 'rejected-1',
        screenUrl: '/project-a/queued',
      });
      const expectedKind =
        submit === pendingOperationUpdate ? 'resent' : 'deleted';
      expect(result).toEqual({ kind: expectedKind });
      const snapshot = await screenSnapshotRead({
        localStore: store.repositories,
      })('/project-a/queued');
      expect(snapshot.kind).toBe('pinned');
      if (snapshot.kind === 'pinned') {
        expect(snapshot.screen.rejectedOperationCount).toBe(0);
      }
      await waitForEmissionCount(emissions, 2);
      expect(emissions[1]).toEqual({ kind: 'counted', count: 0 });
      stop();
    },
  );

  it('emits the new count after a reload saves the same screen', async () => {
    const store = await setupStore();
    stores.push(store);
    const clock = createInMemoryClock();
    const emissions: unknown[] = [];
    const stop = rejectedOperationCountWatch({
      localStore: store.repositories,
      clock,
      pjcode: 'project-a',
      screenUrl: '/project-a/queued',
      onChange: (state: RejectedOperationCountState) => emissions.push(state),
    });
    await waitForEmissionCount(emissions, 1);
    await store.repositories.pendingOperationRepository.save(
      'project-a',
      operation('rejected-1', 'Rejected'),
    );
    await screenSnapshotReload({ localStore: store.repositories, clock })({
      pjcode: 'project-a',
      screenUrl: '/project-a/queued',
    });

    await waitForEmissionCount(emissions, 2);
    expect(emissions[1]).toEqual({ kind: 'counted', count: 1 });
    stop();
  });

  it('does not lose a screen save while the initial reload is in flight', async () => {
    const store = await setupStore();
    stores.push(store);
    const clock = createInMemoryClock();
    let firstSaveStarted: () => void = () => {};
    const firstSaveStartedPromise = new Promise<void>((resolve) => {
      firstSaveStarted = resolve;
    });
    let releaseFirstSave: () => void = () => {};
    const firstSaveReleasePromise = new Promise<void>((resolve) => {
      releaseFirstSave = resolve;
    });
    const originalSave = store.repositories.screenSnapshotRepository.save;
    let saveCount = 0;
    store.repositories.screenSnapshotRepository.save = async (screen) => {
      if (saveCount === 0) {
        saveCount += 1;
        firstSaveStarted();
        await firstSaveReleasePromise;
      }
      await originalSave(screen);
    };
    const emissions: unknown[] = [];
    const stop = rejectedOperationCountWatch({
      localStore: store.repositories,
      clock,
      pjcode: 'project-a',
      screenUrl: '/project-a/queued',
      onChange: (state: RejectedOperationCountState) => emissions.push(state),
    });

    await firstSaveStartedPromise;
    await store.repositories.pendingOperationRepository.save(
      'project-a',
      operation('rejected-1', 'Rejected'),
    );
    const submit = pendingOperationCreate({
      localStore: store.repositories,
      clock,
    })({
      pjcode: 'project-a',
      screenUrl: '/project-a/queued',
      draft: {
        operationId: 'queued-1',
        kind: 'Status',
        projectItemId: 'item-a',
        value: { statusName: 'Done', commentBody: null },
      },
    });
    releaseFirstSave();
    await submit;
    await waitForEmissionCount(emissions, 2);
    expect(emissions.at(-1)).toEqual({ kind: 'counted', count: 1 });
    stop();
  });

  it('emits the current count when a watch is restarted', async () => {
    const store = await setupStore();
    stores.push(store);
    const clock = createInMemoryClock();
    await store.repositories.pendingOperationRepository.save(
      'project-a',
      operation('rejected-1', 'Rejected'),
    );
    const emissions: unknown[] = [];
    const stop = rejectedOperationCountWatch({
      localStore: store.repositories,
      clock,
      pjcode: 'project-a',
      screenUrl: '/project-a/queued',
      onChange: (state: RejectedOperationCountState) => emissions.push(state),
    });
    await waitForEmissionCount(emissions, 1);
    expect(emissions[0]).toEqual({ kind: 'counted', count: 1 });
    stop();
  });

  it('ignores a screen snapshot saved for another screen URL', async () => {
    const store = await setupStore();
    stores.push(store);
    const clock = createInMemoryClock();
    const emissions: unknown[] = [];
    const stop = rejectedOperationCountWatch({
      localStore: store.repositories,
      clock,
      pjcode: 'project-a',
      screenUrl: '/project-a/queued',
      onChange: (state: RejectedOperationCountState) => emissions.push(state),
    });
    await waitForEmissionCount(emissions, 1);
    await store.repositories.pendingOperationRepository.save(
      'project-a',
      operation('rejected-1', 'Rejected'),
    );
    await screenSnapshotReload({ localStore: store.repositories, clock })({
      pjcode: 'project-a',
      screenUrl: '/project-a/rejected',
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(emissions).toHaveLength(1);
    stop();
  });

  it('counts rejected operations when the project is not cached', async () => {
    const store = await dexieOpenLocalStore({ indexedDB: new IDBFactory() });
    stores.push(store);
    await store.repositories.pendingOperationRepository.save(
      'project-a',
      operation('rejected-1', 'Rejected'),
    );
    const emissions: unknown[] = [];
    const stop = rejectedOperationCountWatch({
      localStore: store.repositories,
      clock: createInMemoryClock(),
      pjcode: 'project-a',
      screenUrl: '/project-a/queued',
      onChange: (state: RejectedOperationCountState) => emissions.push(state),
    });
    await waitForEmissionCount(emissions, 1);
    expect(emissions[0]).toEqual({ kind: 'counted', count: 1 });
    stop();
  });

  it('does not emit after stop', async () => {
    const store = await setupStore();
    stores.push(store);
    const emissions: unknown[] = [];
    const stop = rejectedOperationCountWatch({
      localStore: store.repositories,
      clock: createInMemoryClock(),
      pjcode: 'project-a',
      screenUrl: '/project-a/queued',
      onChange: (state: RejectedOperationCountState) => emissions.push(state),
    });
    await waitForEmissionCount(emissions, 1);
    stop();
    await store.repositories.pendingOperationRepository.save(
      'project-a',
      operation('rejected-1', 'Rejected'),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(emissions).toHaveLength(1);
  });

  it('emits unavailable when the initial reload fails', async () => {
    const store = await setupStore();
    stores.push(store);
    store.repositories.projectRepository.load = async () => {
      throw new Error('reload failed');
    };
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const emissions: unknown[] = [];
    const stop = rejectedOperationCountWatch({
      localStore: store.repositories,
      clock: createInMemoryClock(),
      pjcode: 'project-a',
      screenUrl: '/project-a/queued',
      onChange: (state: RejectedOperationCountState) => emissions.push(state),
    });
    await waitForEmissionCount(emissions, 1);
    expect(emissions[0]).toEqual({
      kind: 'unavailable',
      message: 'reload failed',
    });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
    stop();
  });
});
