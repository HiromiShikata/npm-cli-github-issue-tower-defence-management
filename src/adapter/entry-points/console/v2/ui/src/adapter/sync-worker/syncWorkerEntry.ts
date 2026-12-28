import { projectSyncRun } from '../../usecase/projectSyncRun';
import { dexieOpenLocalStore } from '../repository/dexieLocalStore';
import { createHttpServerGateway } from '../repository/httpServerGateway';
import { createSseServerChangeStream } from '../repository/sseServerChangeStream';
import { projectSyncWorkerStart } from './projectSyncWorkerStart';
import { createQueuedPendingOperationSignalSource } from './queuedPendingOperationSignalSource';
import { createSyncWorkerMessageHandler } from './syncWorkerMessageHandle';
import {
  combineSyncWorkerSignalSources,
  createScopeSyncWorkerSignalSource,
} from './syncWorkerSignal';
import type { SyncWorkerStartMessage } from './syncWorkerStartMessage';
import { createWebLocksSyncLockManager } from './webLocksSyncLockManager';

type WorkerScope = {
  addEventListener: (
    type: 'message' | 'online',
    listener: (event: { data?: unknown }) => void,
  ) => void;
  removeEventListener: (
    type: 'message' | 'online',
    listener: (event: { data?: unknown }) => void,
  ) => void;
};
const workerScope = globalThis as unknown as WorkerScope;

const startProjectSync = async (
  startMessage: SyncWorkerStartMessage,
): Promise<void> => {
  const localStore = await dexieOpenLocalStore();
  const serverGateway = createHttpServerGateway({
    baseUrl: startMessage.baseUrl,
    fetch: globalThis.fetch,
  });
  const cursor = await localStore.repositories.syncCursorRepository.load(
    startMessage.pjcode,
  );
  const serverChangeStream = createSseServerChangeStream({
    baseUrl: startMessage.baseUrl,
    readCursorRevision: () => cursor?.revision ?? 0,
    createEventSource: (url) => new EventSource(url),
  });
  const signalSource = combineSyncWorkerSignalSources([
    createScopeSyncWorkerSignalSource(workerScope),
    createQueuedPendingOperationSignalSource(() =>
      localStore.repositories.pendingOperationRepository.listByProject(
        startMessage.pjcode,
      ),
    ),
  ]);
  const timer = {
    every: (intervalMilliseconds: number, handler: () => void) => {
      const timerId = globalThis.setInterval(handler, intervalMilliseconds);
      return () => globalThis.clearInterval(timerId);
    },
  };
  const clock = { now: () => new Date() };
  projectSyncWorkerStart({
    pjcode: startMessage.pjcode,
    lockManager: createWebLocksSyncLockManager(navigator.locks),
    serverChangeStream,
    signalSource,
    timer,
    reportError: (error) => console.error(error),
    runProjectSync: async (pjcode) => {
      const result = await projectSyncRun({
        localStore: localStore.repositories,
        serverGateway,
        clock,
      })(pjcode);
      if (result.fullSync.kind === 'synced' && result.fullSync.generatedAt)
        globalThis.postMessage({
          kind: 'snapshotGeneratedAt',
          generatedAt: result.fullSync.generatedAt,
        });
    },
  });
};

workerScope.addEventListener(
  'message',
  createSyncWorkerMessageHandler({
    startProjectSync,
    reportError: (error) => console.error(error),
  }),
);
