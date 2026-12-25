import { projectSyncRun } from '../../usecase/projectSyncRun';
import { dexieOpenLocalStore } from '../repository/dexieLocalStore';
import { createHttpServerGateway } from '../repository/httpServerGateway';
import { createSseServerChangeStream } from '../repository/sseServerChangeStream';
import { projectSyncWorkerStart } from './projectSyncWorkerStart';
import { createScopeSyncWorkerSignalSource } from './syncWorkerSignal';
import { createWebLocksSyncLockManager } from './webLocksSyncLockManager';

type StartMessage = { kind: 'start'; pjcode: string; baseUrl: string };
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

workerScope.addEventListener('message', (event) => {
  if (
    typeof event.data !== 'object' ||
    event.data === null ||
    !('kind' in event.data) ||
    event.data.kind !== 'start'
  )
    return;
  const startMessage = event.data as StartMessage;
  void (async () => {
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
    const signalSource = createScopeSyncWorkerSignalSource(workerScope);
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
        await projectSyncRun({
          localStore: localStore.repositories,
          serverGateway,
          clock,
        })(pjcode);
      },
    });
  })().catch((error: unknown) => console.error(error));
});
