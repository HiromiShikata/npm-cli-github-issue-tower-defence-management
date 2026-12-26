import type {
  SyncWorkerSignal,
  SyncWorkerSignalSource,
} from './syncWorkerSignal';

type ProjectSyncWorkerClientWorker = {
  postMessage: (message: unknown) => void;
  terminate: () => void;
};

type ProjectSyncWorkerClientDependencies = {
  pjcode: string;
  baseUrl?: string;
  createWorker: () => ProjectSyncWorkerClientWorker;
  signalSource: SyncWorkerSignalSource;
};

export const startProjectSyncWorkerClient = ({
  pjcode,
  baseUrl,
  createWorker,
  signalSource,
}: ProjectSyncWorkerClientDependencies): {
  stop: () => void;
  postMessage: (message: SyncWorkerSignal) => void;
} => {
  const worker = createWorker();
  worker.postMessage(
    baseUrl === undefined
      ? { kind: 'start', pjcode }
      : { kind: 'start', pjcode, baseUrl },
  );
  const unsubscribe = signalSource.subscribe((signal: SyncWorkerSignal) =>
    worker.postMessage(signal),
  );
  return {
    postMessage: (message) => worker.postMessage(message),
    stop: () => {
      unsubscribe();
      worker.terminate();
    },
  };
};
