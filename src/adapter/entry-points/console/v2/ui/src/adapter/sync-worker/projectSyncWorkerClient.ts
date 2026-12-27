import type {
  SyncWorkerSignal,
  SyncWorkerSignalSource,
} from './syncWorkerSignal';

type ProjectSyncWorkerClientWorker = {
  postMessage: (message: unknown) => void;
  terminate: () => void;
  onmessage?: ((event: MessageEvent<unknown>) => void) | null;
};

type ProjectSyncWorkerClientDependencies = {
  pjcode: string;
  baseUrl?: string;
  createWorker: () => ProjectSyncWorkerClientWorker;
  signalSource: SyncWorkerSignalSource;
  onGeneratedAt?: (generatedAt: string) => void;
};

export const startProjectSyncWorkerClient = ({
  pjcode,
  baseUrl,
  createWorker,
  signalSource,
  onGeneratedAt,
}: ProjectSyncWorkerClientDependencies): {
  stop: () => void;
  postMessage: (message: SyncWorkerSignal) => void;
} => {
  const worker = createWorker();
  if (onGeneratedAt !== undefined)
    worker.onmessage = (event) => {
      const data = event.data;
      if (
        typeof data === 'object' &&
        data !== null &&
        'kind' in data &&
        data.kind === 'snapshotGeneratedAt' &&
        'generatedAt' in data &&
        typeof data.generatedAt === 'string'
      )
        onGeneratedAt(data.generatedAt);
    };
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
