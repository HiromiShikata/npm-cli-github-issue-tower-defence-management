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
  let inFlight: Promise<TResult> | null = null;
  return (request) => {
    if (inFlight !== null) return inFlight;
    try {
      inFlight = Promise.resolve(run(request)).then(
        (result) => {
          inFlight = null;
          return result;
        },
        (error: unknown) => {
          inFlight = null;
          throw error;
        },
      );
    } catch (error) {
      return Promise.resolve().then(() => {
        throw error;
      });
    }
    return inFlight;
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
