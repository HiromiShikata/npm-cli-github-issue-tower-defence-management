import path from 'node:path';
import workerThreads from 'node:worker_threads';
import type { IssueUpdate } from '../../../domain/entities/IssueUpdate';
import {
  createSyncHandler,
  SyncRequest,
  SyncOperation,
} from './consoleListItemUpdateSyncWorker';

export const resolveConsoleListItemUpdateSyncWorkerPath = (
  moduleFileName: string,
): string =>
  path.join(
    path.dirname(moduleFileName),
    'consoleListItemUpdateSyncWorker' + path.extname(moduleFileName),
  );

export const createConsoleListItemUpdateSyncWorkerHost = (input: {
  consoleDataOutputDir: string;
  workerFilePath: string;
  runInProcess?: boolean;
}) => {
  const handle = createSyncHandler(input.consoleDataOutputDir);
  let worker: workerThreads.Worker | null = null;
  let nextId = 0;
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let inProcessQueue: Promise<void> = Promise.resolve();
  let terminating: Promise<void> | null = null;
  const startWorker = (): workerThreads.Worker => {
    if (worker) return worker;
    const current = new workerThreads.Worker(input.workerFilePath, {
      workerData: {
        consoleListItemUpdateSync: true,
        consoleDataOutputDir: input.consoleDataOutputDir,
      },
    });
    worker = current;
    current.unref();
    const fail = (error: Error): void => {
      if (worker !== current) return;
      worker = null;
      for (const call of pending.values()) call.reject(error);
      pending.clear();
    };
    current.on(
      'message',
      (response: {
        id: number;
        ok: boolean;
        value: unknown;
        message: string;
      }) => {
        const call = pending.get(response.id);
        if (!call) return;
        pending.delete(response.id);
        if (response.ok) call.resolve(response.value);
        else call.reject(new Error(response.message));
      },
    );
    current.on('error', fail);
    current.on('exit', (code) => {
      if (code !== 0 || pending.size > 0)
        fail(new Error(`Console sync worker exited with code ${code}`));
      else if (worker === current) worker = null;
    });
    return current;
  };
  const request = <T>(
    pjcode: string,
    operation: SyncOperation,
    decode: (value: unknown) => T,
  ): Promise<T> => {
    const message: SyncRequest = { id: ++nextId, pjcode, ...operation };
    if (input.runInProcess) {
      const result = inProcessQueue.then(() => decode(handle(message)));
      inProcessQueue = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    }
    return new Promise<T>((resolve, reject) => {
      try {
        const current = startWorker();
        pending.set(message.id, {
          resolve: (value) => {
            try {
              resolve(decode(value));
            } catch (error) {
              reject(error instanceof Error ? error : new Error(String(error)));
            }
          },
          reject,
        });
        current.postMessage(message);
      } catch (error) {
        pending.delete(message.id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  };
  return {
    repositoryForPjcode: (pjcode: string) => ({
      listRepositoryNamesWithOwner: () =>
        request(
          pjcode,
          { method: 'listRepositoryNamesWithOwner', args: [] },
          (value): string[] => {
            if (
              Array.isArray(value) &&
              value.every((name: unknown) => typeof name === 'string')
            )
              return value;
            throw new Error('Invalid console sync worker response');
          },
        ),
      readIssueUpdateWatermark: (name: string) =>
        request(
          pjcode,
          { method: 'readIssueUpdateWatermark', args: [name] },
          (value): Date | null => {
            if (value === null || value instanceof Date) return value;
            throw new Error('Invalid console sync worker response');
          },
        ),
      patchIssueUpdates: (updates: IssueUpdate[]) =>
        request(
          pjcode,
          { method: 'patchIssueUpdates', args: [updates] },
          (value): boolean => {
            if (typeof value === 'boolean') return value;
            throw new Error('Invalid console sync worker response');
          },
        ),
      writeIssueUpdateWatermarks: (watermarks: ReadonlyMap<string, Date>) =>
        request(
          pjcode,
          { method: 'writeIssueUpdateWatermarks', args: [watermarks] },
          (): void => undefined,
        ),
    }),
    terminate: (): Promise<void> => {
      if (terminating) return terminating;
      terminating = (async () => {
        await inProcessQueue;
        while (pending.size > 0) {
          await Promise.allSettled(
            [...pending.values()].map(
              (call) =>
                new Promise<void>((resolve) => {
                  const oldResolve = call.resolve;
                  const oldReject = call.reject;
                  call.resolve = (value) => {
                    oldResolve(value);
                    resolve();
                  };
                  call.reject = (error) => {
                    oldReject(error);
                    resolve();
                  };
                }),
            ),
          );
        }
        const current = worker;
        if (current) {
          worker = null;
          await current.terminate();
        }
      })();
      return terminating;
    },
  };
};
