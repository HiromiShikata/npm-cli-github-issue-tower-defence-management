import * as path from 'path';
import { Worker } from 'worker_threads';
import {
  computeDashboardContent,
  type DashboardComposeWorkerMessage,
  type DashboardComposeWorkerRequest,
} from './dashboardComposeWorker';

export type { DashboardComposeWorkerRequest } from './dashboardComposeWorker';

export const createCoalescedRunner = <TRequest, TResult>(
  run: (request: TRequest) => Promise<TResult>,
): ((request: TRequest) => Promise<TResult>) => {
  let running = false;
  let pending: {
    request: TRequest;
    promise: Promise<TResult>;
    resolve: (result: TResult) => void;
    reject: (error: unknown) => void;
  } | null = null;

  const start = async (request: TRequest): Promise<TResult> => {
    running = true;
    try {
      return await run(request);
    } finally {
      running = false;
      const next = pending;
      pending = null;
      if (next !== null) {
        start(next.request).then(next.resolve, next.reject);
      }
    }
  };

  return (request) => {
    if (!running) return start(request);
    if (pending !== null) {
      pending.request = request;
      return pending.promise;
    }
    let resolve!: (result: TResult) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<TResult>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    pending = { request, promise, resolve, reject };
    return promise;
  };
};

export const resolveDashboardComposeWorkerPath = (
  moduleFileName: string,
): string =>
  path.join(
    path.dirname(moduleFileName),
    'dashboardComposeWorker' + path.extname(moduleFileName),
  );

export const shouldRunDashboardComposeInProcess = (
  moduleFileName: string,
): boolean => path.extname(moduleFileName) === '.ts';

export type DashboardComposeWorkerOptions = {
  forceWorkerThread?: boolean;
  workerFilePath?: string;
};

const activeWorkers = new Set<Worker>();

export const runDashboardComposeInWorker = async (
  request: DashboardComposeWorkerRequest,
  options: DashboardComposeWorkerOptions = {},
): Promise<Buffer | null> => {
  if (
    options.forceWorkerThread !== true &&
    shouldRunDashboardComposeInProcess(__filename)
  )
    return computeDashboardContent(request);
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      options.workerFilePath ?? resolveDashboardComposeWorkerPath(__filename),
      { workerData: { dashboardCompose: true, request } },
    );
    worker.unref();
    activeWorkers.add(worker);
    let received = false;
    worker.once('message', (message: DashboardComposeWorkerMessage) => {
      received = true;
      if (message.kind === 'error') {
        const error = new Error(message.message);
        error.name = message.name;
        error.stack = message.stack;
        reject(error);
      } else {
        resolve(message.content === null ? null : Buffer.from(message.content));
      }
    });
    worker.once('error', (error) => {
      activeWorkers.delete(worker);
      reject(error instanceof Error ? error : new Error(String(error)));
    });
    worker.once('exit', (code) => {
      activeWorkers.delete(worker);
      if (!received)
        reject(
          new Error(
            `Dashboard compose worker exited without a result (code ${code})`,
          ),
        );
    });
  });
};

export const terminateDashboardComposeWorkers = async (): Promise<void> => {
  await Promise.all([...activeWorkers].map((worker) => worker.terminate()));
};
