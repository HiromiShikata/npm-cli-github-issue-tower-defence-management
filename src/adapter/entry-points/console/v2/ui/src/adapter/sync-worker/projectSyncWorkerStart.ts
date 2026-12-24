import type { ServerChangeStream } from '../../usecase/adapter-interface/serverChangeStream';
import type { SyncLockManager } from '../../usecase/adapter-interface/syncLockManager';
import type {
  SyncWorkerSignalSource,
  SyncWorkerTimer,
} from './syncWorkerSignal';

export type ProjectSyncWorkerDependencies = {
  pjcode: string;
  lockManager: SyncLockManager;
  serverChangeStream: ServerChangeStream;
  signalSource: SyncWorkerSignalSource;
  timer: SyncWorkerTimer;
  reportError: (error: unknown) => void;
  runProjectSync: (pjcode: string) => Promise<void>;
};
export type ProjectSyncWorkerHandle = { stop: () => void };

export const projectSyncWorkerStart = ({
  pjcode,
  lockManager,
  serverChangeStream,
  signalSource,
  timer,
  reportError,
  runProjectSync,
}: ProjectSyncWorkerDependencies): ProjectSyncWorkerHandle => {
  let stopped = false;
  let wake: (() => void) | null = null;
  let unsubscribe: (() => void) | null = null;

  void lockManager.runExclusively(`project:${pjcode}`, async () => {
    if (stopped) return;
    let passRequested = true;
    const requestQueuedPass = () => {
      if (stopped) return;
      passRequested = true;
      wake?.();
    };
    const unsubscribeStream = serverChangeStream.subscribe(pjcode, {
      onPatch: requestQueuedPass,
      onResync: requestQueuedPass,
    });
    const unsubscribeSignal = signalSource.subscribe(requestQueuedPass);
    const unsubscribeTimer = timer.every(60000, requestQueuedPass);
    unsubscribe = () => {
      unsubscribeStream();
      unsubscribeSignal();
      unsubscribeTimer();
      unsubscribe = null;
    };
    try {
      while (!stopped) {
        if (!passRequested) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = null;
          continue;
        }
        passRequested = false;
        try {
          await runProjectSync(pjcode);
        } catch (error) {
          reportError(error);
        }
      }
    } finally {
      unsubscribe?.();
    }
  });

  return {
    stop: () => {
      stopped = true;
      unsubscribe?.();
      wake?.();
    },
  };
};
