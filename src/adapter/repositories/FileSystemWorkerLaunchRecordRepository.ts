import { mkdir, readdir, readFile, rename, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import {
  WORKER_LAUNCH_SETTLEMENTS,
  WorkerLaunchRecord,
  WorkerLaunchSettlement,
} from '../../domain/entities/WorkerLaunchRecord';
import { WorkerLaunchRecordRepository } from '../../domain/usecases/adapter-interfaces/WorkerLaunchRecordRepository';
import {
  JsonObject,
  parseJsonObject,
  readNullableStringField,
  readStringField,
} from './parseJsonFields';

export class FileSystemWorkerLaunchRecordRepository implements WorkerLaunchRecordRepository {
  constructor(private readonly directoryPath: string) {}

  listRecords = async (): Promise<WorkerLaunchRecord[]> => {
    let fileNames: string[];
    try {
      fileNames = await readdir(this.directoryPath);
    } catch (error) {
      if (isNodeErrorWithCode(error, 'ENOENT')) return [];
      throw error;
    }
    const records: WorkerLaunchRecord[] = [];
    for (const fileName of fileNames) {
      if (!fileName.endsWith('.json')) continue;
      const content = await readFile(
        path.join(this.directoryPath, fileName),
        'utf8',
      );
      records.push(parseWorkerLaunchRecord(content));
    }
    return records;
  };

  createRecord = async (record: WorkerLaunchRecord): Promise<void> => {
    await this.writeRecord(record);
  };

  settleRecord = async (
    launchId: string,
    settlement: WorkerLaunchSettlement,
  ): Promise<void> => {
    const filePath = this.filePathOf(launchId);
    const current = parseWorkerLaunchRecord(await readFile(filePath, 'utf8'));
    await this.writeRecord({ ...current, settlement });
  };

  recordLaunchHost = async (
    launchId: string,
    hostName: string,
    hostBootId: string,
  ): Promise<void> => {
    const filePath = this.filePathOf(launchId);
    const current = parseWorkerLaunchRecord(await readFile(filePath, 'utf8'));
    if (current.hostName !== null) return;
    await this.writeRecord({ ...current, hostName, hostBootId });
  };

  private filePathOf = (launchId: string): string =>
    path.join(this.directoryPath, `${launchId}.json`);

  private writeRecord = async (record: WorkerLaunchRecord): Promise<void> => {
    await mkdir(this.directoryPath, { recursive: true });
    const filePath = this.filePathOf(record.launchId);
    const temporaryPath = `${filePath}.${process.pid}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(record)}\n`, 'utf8');
    await rename(temporaryPath, filePath);
  };
}

const isNodeErrorWithCode = (error: unknown, code: string): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  error.code === code;

export const parseWorkerLaunchRecord = (
  content: string,
): WorkerLaunchRecord => {
  const object = parseJsonObject(content);
  return {
    launchId: readStringField(object, 'launchId'),
    issueUrl: readStringField(object, 'issueUrl'),
    hostName: readNullableStringField(object, 'hostName'),
    hostBootId: readNullableStringField(object, 'hostBootId'),
    launchedAt: readStringField(object, 'launchedAt'),
    oauthTokenName: readNullableStringField(object, 'oauthTokenName'),
    settlement: readSettlementField(object),
  };
};

const readSettlementField = (
  object: JsonObject,
): WorkerLaunchSettlement | null => {
  const value = readNullableStringField(object, 'settlement');
  if (value === null) return null;
  const settlement = WORKER_LAUNCH_SETTLEMENTS.find(
    (candidate) => candidate === value,
  );
  if (settlement === undefined) {
    throw new Error(`unknown settlement ${value}`);
  }
  return settlement;
};

export const defaultWorkerLaunchRecordDirectoryPath = (): string =>
  path.join(
    process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'),
    'tdpm',
    'worker-launches',
  );
