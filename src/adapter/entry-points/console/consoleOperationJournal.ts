import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

export type ConsoleOperationStep = {
  key: string;
  phase: 'writing' | 'done' | 'queued';
  args: unknown[];
  result: unknown;
};

export type ConsoleAcceptedOperation = {
  version: 1;
  sequence: number;
  actionId: string;
  requestPath: string;
  body: Record<string, unknown>;
  acceptedAtMs: number;
  steps: ConsoleOperationStep[];
};

export type ConsoleOperationJournal = {
  accept(input: {
    actionId: string;
    requestPath: string;
    body: Record<string, unknown>;
    acceptedAtMs: number;
  }): ConsoleAcceptedOperation;
  get(actionId: string): ConsoleAcceptedOperation | null;
  list(): ConsoleAcceptedOperation[];
  saveStep(actionId: string, step: ConsoleOperationStep): void;
  complete(actionId: string): void;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isStep = (value: unknown): value is ConsoleOperationStep =>
  isRecord(value) &&
  typeof value.key === 'string' &&
  ['writing', 'done', 'queued'].includes(String(value.phase)) &&
  Array.isArray(value.args);
const isOperation = (value: unknown): value is ConsoleAcceptedOperation =>
  isRecord(value) &&
  value.version === 1 &&
  typeof value.actionId === 'string' &&
  typeof value.sequence === 'number' &&
  Number.isFinite(value.sequence) &&
  typeof value.acceptedAtMs === 'number' &&
  Number.isFinite(value.acceptedAtMs) &&
  typeof value.requestPath === 'string' &&
  isRecord(value.body) &&
  Array.isArray(value.steps) &&
  value.steps.every(isStep);
const errorCode = (error: unknown): unknown =>
  isRecord(error) ? error.code : null;

export const createConsoleOperationJournal = (
  directory: string,
): ConsoleOperationJournal => {
  const fileOf = (actionId: string): string =>
    path.join(
      directory,
      `${crypto.createHash('sha256').update(actionId).digest('hex')}.json`,
    );
  const read = (file: string): ConsoleAcceptedOperation | null => {
    try {
      const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!isOperation(value)) throw new Error('Invalid operation record');
      return value;
    } catch (error) {
      if (errorCode(error) !== 'ENOENT')
        console.error(
          '[console-operation-journal] Cannot read operation:',
          error,
        );
      return null;
    }
  };
  const list = (): ConsoleAcceptedOperation[] => {
    let files: string[];
    try {
      files = fs.readdirSync(directory);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return [];
      console.error(
        '[console-operation-journal] Cannot list operations:',
        error,
      );
      return [];
    }
    return files
      .filter((file) => /^[0-9a-f]{64}\.json$/.test(file))
      .map((file) => read(path.join(directory, file)))
      .filter((value): value is ConsoleAcceptedOperation => value !== null)
      .sort(
        (a, b) => a.acceptedAtMs - b.acceptedAtMs || a.sequence - b.sequence,
      );
  };
  let sequence = list().reduce(
    (maximum, operation) => Math.max(maximum, operation.sequence),
    0,
  );
  const write = (operation: ConsoleAcceptedOperation): void => {
    fs.mkdirSync(directory, { recursive: true });
    const target = fileOf(operation.actionId);
    const temporary = `${target}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(operation), { flag: 'wx' });
      fs.renameSync(temporary, target);
    } catch (error) {
      fs.rmSync(temporary, { force: true });
      throw error;
    }
  };
  const get = (actionId: string): ConsoleAcceptedOperation | null =>
    read(fileOf(actionId));
  return {
    accept(input) {
      const existing = get(input.actionId);
      if (existing !== null) return existing;
      const operation: ConsoleAcceptedOperation = {
        version: 1,
        sequence: ++sequence,
        ...input,
        steps: [],
      };
      write(operation);
      return operation;
    },
    get,
    list,
    saveStep(actionId, step) {
      const operation = get(actionId);
      if (operation === null) throw new Error('Operation not found');
      const index = operation.steps.findIndex(
        (candidate) => candidate.key === step.key,
      );
      if (index < 0) operation.steps.push(step);
      else operation.steps[index] = step;
      write(operation);
    },
    complete(actionId) {
      try {
        fs.unlinkSync(fileOf(actionId));
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw error;
      }
    },
  };
};
