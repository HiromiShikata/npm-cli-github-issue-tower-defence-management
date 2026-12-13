import * as fs from 'fs';
import * as path from 'path';
import { redactSecrets } from '../../../domain/services/secretRedaction';
import type { WorkerHostCredentialRejection } from '../../../domain/usecases/workerHostCredentialRejection';

export const WORKER_HOST_CREDENTIAL_ALERT_FILE_NAME =
  'worker-host-credential-alert.json';

const alertFilePathOf = (consoleDataOutputDir: string): string =>
  path.join(consoleDataOutputDir, WORKER_HOST_CREDENTIAL_ALERT_FILE_NAME);

export const writeWorkerHostCredentialAlert = (
  consoleDataOutputDir: string,
  rejection: WorkerHostCredentialRejection,
): void => {
  fs.mkdirSync(consoleDataOutputDir, { recursive: true });
  fs.writeFileSync(
    alertFilePathOf(consoleDataOutputDir),
    JSON.stringify({
      ...rejection,
      awStdoutLine: redactSecrets(rejection.awStdoutLine),
    }),
    'utf8',
  );
};

export const clearWorkerHostCredentialAlert = (
  consoleDataOutputDir: string,
): void => {
  try {
    fs.unlinkSync(alertFilePathOf(consoleDataOutputDir));
  } catch (error) {
    if (!(
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ENOENT'
    )) {
      throw error;
    }
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isWorkerHostCredentialRejection = (
  value: unknown,
): value is WorkerHostCredentialRejection =>
  isRecord(value) &&
  typeof value.hostName === 'string' &&
  typeof value.exitCode === 'number' &&
  typeof value.awStdoutLine === 'string' &&
  typeof value.occurredAt === 'string';

export const readWorkerHostCredentialAlert = (
  consoleDataOutputDir: string,
): WorkerHostCredentialRejection | null => {
  let content: string;
  try {
    content = fs.readFileSync(alertFilePathOf(consoleDataOutputDir), 'utf8');
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return null;
    }
    console.error(
      `Failed to read worker host credential alert file ${alertFilePathOf(consoleDataOutputDir)}`,
      error,
    );
    return null;
  }
  try {
    const value: unknown = JSON.parse(content);
    if (!isWorkerHostCredentialRejection(value)) {
      console.error(
        `Invalid worker host credential alert file ${alertFilePathOf(consoleDataOutputDir)}`,
      );
      return null;
    }
    return value;
  } catch (error) {
    console.error(
      `Invalid worker host credential alert file ${alertFilePathOf(consoleDataOutputDir)}`,
      error,
    );
    return null;
  }
};
