import { randomUUID } from 'crypto';
import { localStorageCacheBaseDirectory } from './localStorageCacheDirectory';
import { LocalStorageRepository } from './LocalStorageRepository';

export type Sleep = (milliseconds: number) => Promise<void>;

const realSleep: Sleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

export const PROJECT_CACHE_LOCK_STALE_TIMEOUT_MS = 30_000;

export const PROJECT_CACHE_LOCK_ACQUIRE_TIMEOUT_MS = 30_000;

export const PROJECT_CACHE_LOCK_RETRY_DELAY_MS = 50;

export class ProjectCacheLockBusyError extends Error {}

export class LocalStorageCacheRepository {
  private pendingPatchCounter = 0;
  constructor(
    readonly localStorageRepository: LocalStorageRepository,
    readonly cachePath = localStorageCacheBaseDirectory(),
  ) {}

  getLatest = async (
    key: string,
  ): Promise<{
    value: object;
    timestamp: Date;
  } | null> => {
    const dirPath = `${this.cachePath}/${key}`;
    const latestFile = (
      await this.localStorageRepository.listFilesAsync(dirPath)
    )
      .filter((fileName) => !fileName.endsWith('.tmp'))
      .sort((a, b) => a.localeCompare(b))
      .reverse()[0];
    if (!latestFile) {
      return null;
    }
    const valueStr = await this.localStorageRepository.readAsync(
      `${dirPath}/${latestFile}`,
    );
    if (!valueStr) {
      return null;
    }
    let value: unknown;
    try {
      value = JSON.parse(valueStr);
    } catch {
      return null;
    }
    if (typeof value !== 'object' || value === null) {
      return null;
    }
    const timestampStr = latestFile.split('.')[0];
    return {
      value,
      timestamp: new Date(timestampStr),
    };
  };
  set = async <T>(key: string, value: T): Promise<void> => {
    const dirPath = `${this.cachePath}/${key}`;
    await this.localStorageRepository.mkdirAsync(dirPath);
    const timestamp = new Date().toISOString();
    const finalPath = `${dirPath}/${timestamp}.json`;
    const tmpPath = `${finalPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await this.localStorageRepository.writeAsync(
      tmpPath,
      JSON.stringify(value),
    );
    await this.localStorageRepository.renameAsync(tmpPath, finalPath);
  };
  getSingle = async (key: string): Promise<unknown> => {
    const dirPath = `${this.cachePath}/${key}`;
    const fileName = 'latest.json';
    let valueStr: string;
    try {
      valueStr = await this.localStorageRepository.readAsync(
        `${dirPath}/${fileName}`,
      );
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        return null;
      }
      throw error;
    }
    if (!valueStr) {
      return null;
    }
    try {
      return JSON.parse(valueStr);
    } catch {
      return null;
    }
  };
  setSingle = async <T>(key: string, value: T): Promise<void> => {
    const dirPath = `${this.cachePath}/${key}`;
    await this.localStorageRepository.mkdirAsync(dirPath);
    const finalPath = `${dirPath}/latest.json`;
    const tmpPath = `${finalPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await this.localStorageRepository.writeAsync(
      tmpPath,
      JSON.stringify(value),
    );
    await this.localStorageRepository.renameAsync(tmpPath, finalPath);
  };
  getSingleFingerprint = async (
    key: string,
  ): Promise<ReturnType<LocalStorageRepository['statFingerprint']>> =>
    this.localStorageRepository.statFingerprintAsync(
      `${this.cachePath}/${key}/latest.json`,
    );
  appendPendingPatch = async (
    key: string,
    payload: unknown,
  ): Promise<string> => {
    const dirPath = `${this.cachePath}/${key}.pending`;
    await this.localStorageRepository.mkdirAsync(dirPath);
    const timestamp = String(Date.now()).padStart(13, '0');
    const counter = String(this.pendingPatchCounter++).padStart(6, '0');
    const fileName = `${timestamp}-${counter}-${process.pid}-${randomUUID()}.json`;
    const finalPath = `${dirPath}/${fileName}`;
    const tmpPath = `${finalPath}.tmp`;
    await this.localStorageRepository.writeAsync(
      tmpPath,
      JSON.stringify(payload),
    );
    await this.localStorageRepository.renameAsync(tmpPath, finalPath);
    return fileName;
  };
  listPendingPatchesSync = (
    key: string,
  ): Array<{ fileName: string; payload: unknown }> | null => {
    const dirPath = `${this.cachePath}/${key}.pending`;
    const fileNames = this.localStorageRepository
      .listFiles(dirPath)
      .filter((fileName) => fileName.endsWith('.json'))
      .sort();
    if (fileNames.length === 0) return null;
    return fileNames.flatMap((fileName) => {
      try {
        const content =
          this.localStorageRepository.read(`${dirPath}/${fileName}`) ?? '';
        const payload: unknown = JSON.parse(content);
        return [{ fileName, payload }];
      } catch (error) {
        console.error(
          `Failed to parse pending patch ${dirPath}/${fileName}`,
          error,
        );
        return [];
      }
    });
  };
  listPendingPatches = async (
    key: string,
  ): Promise<Array<{ fileName: string; payload: unknown }> | null> => {
    const dirPath = `${this.cachePath}/${key}.pending`;
    const fileNames = (
      await this.localStorageRepository.listFilesAsync(dirPath)
    )
      .filter((fileName) => fileName.endsWith('.json'))
      .sort();
    if (fileNames.length === 0) return null;
    const patches: Array<{ fileName: string; payload: unknown }> = [];
    for (const fileName of fileNames) {
      try {
        const content =
          (await this.localStorageRepository.readAsync(
            `${dirPath}/${fileName}`,
          )) ?? '';
        patches.push({ fileName, payload: JSON.parse(content) });
      } catch (error) {
        console.error(
          `Failed to parse pending patch ${dirPath}/${fileName}`,
          error,
        );
      }
    }
    return patches;
  };
  removePendingPatches = async (
    key: string,
    fileNames: string[],
  ): Promise<void> => {
    const dirPath = `${this.cachePath}/${key}.pending`;
    for (const fileName of fileNames) {
      await this.localStorageRepository.removeAsync(`${dirPath}/${fileName}`);
    }
  };
  private writeExclusiveRecord = async (
    path: string,
    record: Record<string, unknown>,
  ): Promise<boolean> => {
    return this.localStorageRepository.tryCreateExclusiveAsync(
      path,
      JSON.stringify(record),
    );
  };
  private ownerRecord = (token: string): Record<string, unknown> => ({
    token,
    pid: process.pid,
    processStartTime: this.localStorageRepository.readProcessStartTime(
      process.pid,
    ),
    commandName: process.argv[1] ?? process.argv[0] ?? 'unknown',
    acquiredAt: new Date().toISOString(),
  });
  private writeLockRecord = async (lockPath: string): Promise<string> => {
    const token = randomUUID();
    return (await this.writeExclusiveRecord(lockPath, this.ownerRecord(token)))
      ? token
      : '';
  };
  private parseLockRecord = (
    content: string | null,
  ): {
    token: string;
    pid: number;
    processStartTime: string | null;
    commandName: string;
  } | null => {
    if (content === null) return null;
    try {
      const value: unknown = JSON.parse(content);
      if (typeof value !== 'object' || value === null) return null;
      if (
        !('token' in value) ||
        typeof value.token !== 'string' ||
        !('pid' in value) ||
        typeof value.pid !== 'number'
      )
        return null;
      return {
        token: value.token,
        pid: value.pid,
        processStartTime:
          'processStartTime' in value &&
          typeof value.processStartTime === 'string'
            ? value.processStartTime
            : null,
        commandName:
          'commandName' in value && typeof value.commandName === 'string'
            ? value.commandName
            : 'unknown',
      };
    } catch {
      return null;
    }
  };
  private isDead = (
    record: ReturnType<LocalStorageCacheRepository['parseLockRecord']>,
  ): boolean => {
    if (record === null) return false;
    if (!this.localStorageRepository.isProcessAlive(record.pid)) return true;
    const currentStart = this.localStorageRepository.readProcessStartTime(
      record.pid,
    );
    return (
      record.processStartTime !== null &&
      currentStart !== null &&
      record.processStartTime !== currentStart
    );
  };
  private isStale = async (
    lockPath: string,
    now: () => number,
  ): Promise<boolean> => {
    const mtimeMs =
      await this.localStorageRepository.statMtimeMsAsync(lockPath);
    return (
      mtimeMs !== null && now() - mtimeMs >= PROJECT_CACHE_LOCK_STALE_TIMEOUT_MS
    );
  };
  private tryTakeover = async (
    lockPath: string,
    observedContent: string,
    now: () => number,
  ): Promise<boolean> => {
    const markerPath = `${lockPath}.takeover`;
    const markerRecord = this.ownerRecord(randomUUID());
    if (!(await this.writeExclusiveRecord(markerPath, markerRecord))) {
      const markerContent =
        await this.localStorageRepository.readOrNullAsync(markerPath);
      if (markerContent === null) return false;
      const marker = this.parseLockRecord(markerContent);
      if (!this.isDead(marker) && !(await this.isStale(markerPath, now)))
        return false;
      if (!(await this.tryTakeover(markerPath, markerContent, now)))
        return false;
      if (!(await this.writeExclusiveRecord(markerPath, markerRecord)))
        return false;
    }
    try {
      if (
        (await this.localStorageRepository.readOrNullAsync(lockPath)) !==
        observedContent
      )
        return false;
      await this.localStorageRepository.removeAsync(lockPath);
      return true;
    } finally {
      await this.localStorageRepository.removeAsync(markerPath);
    }
  };
  private holderDescription = (content: string | null): string => {
    const record = this.parseLockRecord(content);
    return `holder pid=${record?.pid ?? 'unknown'} command=${record?.commandName ?? 'unknown'}`;
  };
  withLock = async <T>(
    key: string,
    fn: () => Promise<T>,
    sleep: Sleep = realSleep,
    now: () => number = Date.now,
    acquireTimeoutMs: number = PROJECT_CACHE_LOCK_ACQUIRE_TIMEOUT_MS,
  ): Promise<T> => {
    const dirPath = `${this.cachePath}/${key}`;
    const lockPath = `${dirPath}/.write.lock`;
    await this.localStorageRepository.mkdirAsync(dirPath);
    const deadline = now() + acquireTimeoutMs;
    let fencingToken: string;
    for (;;) {
      const acquiredToken = await this.writeLockRecord(lockPath);
      if (acquiredToken) {
        fencingToken = acquiredToken;
        break;
      }
      const holderContent =
        await this.localStorageRepository.readOrNullAsync(lockPath);
      const holder = this.parseLockRecord(holderContent);
      if (holderContent !== null && holder !== null && this.isDead(holder)) {
        if (await this.tryTakeover(lockPath, holderContent, now)) continue;
      } else if (await this.isStale(lockPath, now)) {
        await this.localStorageRepository.removeAsync(lockPath);
        continue;
      }
      if (now() >= deadline) {
        const mtimeMs =
          await this.localStorageRepository.statMtimeMsAsync(lockPath);
        const heldSeconds =
          mtimeMs === null
            ? 0
            : Math.max(0, Math.floor((now() - mtimeMs) / 1000));
        throw new ProjectCacheLockBusyError(
          `Timed out waiting for project cache lock: ${key}; ${this.holderDescription(holderContent)} held=${heldSeconds}s`,
        );
      }
      await sleep(PROJECT_CACHE_LOCK_RETRY_DELAY_MS);
    }
    try {
      return await fn();
    } finally {
      const currentLockContent =
        await this.localStorageRepository.readOrNullAsync(lockPath);
      const currentRecord = this.parseLockRecord(currentLockContent);
      if (currentRecord?.token === fencingToken) {
        await this.localStorageRepository.removeAsync(lockPath);
      }
    }
  };
}
