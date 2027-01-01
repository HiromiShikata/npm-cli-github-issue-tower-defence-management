import * as fs from 'fs';
import * as path from 'path';
import { isMainThread, parentPort, workerData } from 'worker_threads';
import {
  ComposeDashboardUseCase,
  dashboardComposeInputHasProjectData,
} from '../../../domain/usecases/dashboard/ComposeDashboardUseCase';
import { readWorkerHostCredentialAlert } from '../handlers/workerHostCredentialAlertFile';
import { buildComposeDashboardInput } from './dashboardComposeService';

export type DashboardComposeWorkerRequest = {
  dashboardDataDir: string | null;
  dashboardProjectNames: string[];
  consoleDataOutputDir: string | null;
  dashboardDir: string | null;
  requestPath: string;
};

export type DashboardComposeWorkerMessage =
  | { kind: 'result'; content: Uint8Array | null }
  | { kind: 'error'; name: string; message: string; stack: string };

export const resolveDashboardFilePath = (
  dashboardDir: string,
  requestPath: string,
): string | null => {
  if (requestPath !== '/tdpm.txt') return null;
  const candidate = path.join(dashboardDir, 'tdpm.txt');
  const resolvedRoot = path.resolve(dashboardDir);
  const resolvedCandidate = path.resolve(candidate);
  if (resolvedCandidate !== path.join(resolvedRoot, 'tdpm.txt')) return null;
  return resolvedCandidate;
};

export const computeDashboardContent = (
  request: DashboardComposeWorkerRequest,
): Buffer | null => {
  if (request.dashboardDataDir !== null) {
    const composeDashboardInput = {
      ...buildComposeDashboardInput({
        dashboardDataDir: request.dashboardDataDir,
        projectNames: request.dashboardProjectNames,
        consoleDataOutputDir: request.consoleDataOutputDir,
      }),
      workerHostCredentialAlert:
        request.consoleDataOutputDir === null
          ? null
          : readWorkerHostCredentialAlert(request.consoleDataOutputDir),
    };
    if (
      dashboardComposeInputHasProjectData(composeDashboardInput) ||
      composeDashboardInput.workerHostCredentialAlert !== null
    ) {
      return Buffer.from(
        new ComposeDashboardUseCase().run(composeDashboardInput),
        'utf-8',
      );
    }
  }
  if (request.dashboardDir === null) return null;
  const filePath = resolveDashboardFilePath(
    request.dashboardDir,
    request.requestPath,
  );
  if (filePath === null) return null;
  try {
    if (!fs.statSync(filePath).isFile()) return null;
    return fs.readFileSync(filePath);
  } catch {
    return null;
  }
};

const isDashboardComposeWorkerRequest = (
  value: unknown,
): value is DashboardComposeWorkerRequest => {
  if (typeof value !== 'object' || value === null) return false;
  return (
    'dashboardDataDir' in value &&
    (typeof value.dashboardDataDir === 'string' ||
      value.dashboardDataDir === null) &&
    'dashboardProjectNames' in value &&
    Array.isArray(value.dashboardProjectNames) &&
    value.dashboardProjectNames.every(
      (name: unknown) => typeof name === 'string',
    ) &&
    'consoleDataOutputDir' in value &&
    (typeof value.consoleDataOutputDir === 'string' ||
      value.consoleDataOutputDir === null) &&
    'dashboardDir' in value &&
    (typeof value.dashboardDir === 'string' || value.dashboardDir === null) &&
    'requestPath' in value &&
    typeof value.requestPath === 'string'
  );
};

const options: unknown = workerData;
if (
  !isMainThread &&
  typeof options === 'object' &&
  options !== null &&
  'dashboardCompose' in options &&
  options.dashboardCompose === true
) {
  try {
    if (
      !('request' in options) ||
      !isDashboardComposeWorkerRequest(options.request)
    )
      throw new Error('Missing dashboard compose request');
    const request = options.request;
    const message: DashboardComposeWorkerMessage = {
      kind: 'result',
      content: computeDashboardContent(request),
    };
    parentPort?.postMessage(message);
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    const message: DashboardComposeWorkerMessage = {
      kind: 'error',
      name: failure.name,
      message: failure.message,
      stack: failure.stack ?? '',
    };
    parentPort?.postMessage(message);
  } finally {
    parentPort?.close();
  }
}
