import { randomUUID } from 'crypto';
import { localStorageCacheBaseDirectory } from './localStorageCacheDirectory';
import { LocalStorageRepository } from './LocalStorageRepository';

export type Sleep = (milliseconds: number) => Promise<void>;

const realSleep: Sleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

export const PROJECT_CACHE_LOCK_STALE_TIMEOUT_MS = 30_000;

export const PROJECT_CACHE_LOCK_ACQUIRE_TIMEOUT_MS = 30_000;

export const PROJECT_CACHE_LOCK_RETRY_DELAY_MS = 50;

// The lock protocol uses the hard-link and process primitives when the storage
// port provides them; test doubles that omit them use the exclusive-create path.
export type LocalStorageCachePort = Omit<
  LocalStorageRepository,
  'tryHardLinkExclusive' | 'isProcessAlive' | 'readProcessStartTime'
> &
  Partial<
    Pick<
      LocalStorageRepository,
      'tryHardLinkExclusive' | 'isProcessAlive' | 'readProcessStartTime'
    >
  >;

export class LocalStorageCacheRepository {
  private pendingPatchCounter = 0;
  constructor(
    readonly localStorageRepository: LocalStorageCachePort,
    readonly cachePath = localStorageCacheBaseDirectory(),
  ) {}

  getLatest = async (
    key: string,
  ): Promise<{
    value: object;
    timestamp: Date;
  } | null> => {
    const dirPath = `${this.cachePath}/${key}`;
    const latestFile = this.localStorageRepository
      .listFiles(dirPath)
      .filter((fileName) => !fileName.endsWith('.tmp'))
      .sort((a, b) => a.localeCompare(b))
      .reverse()[0];
    if (!latestFile) {
      return null;
    }
    const valueStr = this.localStorageRepository.read(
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
    this.localStorageRepository.mkdir(dirPath);
    const timestamp = new Date().toISOString();
    const finalPath = `${dirPath}/${timestamp}.json`;
    const tmpPath = `${finalPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    this.localStorageRepository.write(tmpPath, JSON.stringify(value));
    this.localStorageRepository.rename(tmpPath, finalPath);
  };
  getSingle = async (key: string): Promise<unknown> => {
    const dirPath = `${this.cachePath}/${key}`;
    const fileName = 'latest.json';
    if (!this.localStorageRepository.listFiles(dirPath).includes(fileName)) {
      return null;
    }
    const valueStr = this.localStorageRepository.read(`${dirPath}/${fileName}`);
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
    this.localStorageRepository.mkdir(dirPath);
    const finalPath = `${dirPath}/latest.json`;
    const tmpPath = `${finalPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    this.localStorageRepository.write(tmpPath, JSON.stringify(value));
    this.localStorageRepository.rename(tmpPath, finalPath);
  };
  appendPendingPatch = async (key: string, payload: unknown): Promise<void> => {
    const dirPath = `${this.cachePath}/${key}.pending`;
    this.localStorageRepository.mkdir(dirPath);
    const timestamp = String(Date.now()).padStart(13, '0');
    const counter = String(this.pendingPatchCounter++).padStart(6, '0');
    const fileName = `${timestamp}-${counter}-${process.pid}-${randomUUID()}.json`;
    const finalPath = `${dirPath}/${fileName}`;
    const tmpPath = `${finalPath}.tmp`;
    this.localStorageRepository.write(tmpPath, JSON.stringify(payload));
    this.localStorageRepository.rename(tmpPath, finalPath);
  };
  listPendingPatches = async (
    key: string,
  ): Promise<Array<{ fileName: string; payload: unknown }>> => {
    const dirPath = `${this.cachePath}/${key}.pending`;
    return this.localStorageRepository
      .listFiles(dirPath)
      .filter((fileName) => fileName.endsWith('.json'))
      .sort()
      .flatMap((fileName) => {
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
  removePendingPatches = async (
    key: string,
    fileNames: string[],
  ): Promise<void> => {
    const dirPath = `${this.cachePath}/${key}.pending`;
    for (const fileName of fileNames) {
      this.localStorageRepository.remove(`${dirPath}/${fileName}`);
    }
  };
  private createExclusiveLink = (
    sourcePath: string,
    targetPath: string,
  ): boolean => {
    const tryHardLinkExclusive =
      this.localStorageRepository.tryHardLinkExclusive;
    if (tryHardLinkExclusive)
      return tryHardLinkExclusive(sourcePath, targetPath);
    return this.localStorageRepository.tryCreateExclusive(targetPath);
  };
  private usesHardLinks = (): boolean =>
    typeof this.localStorageRepository.tryHardLinkExclusive === 'function';
  private writeLockRecord = (lockPath: string): string => {
    const token = randomUUID();
    const record = JSON.stringify({
      token,
      pid: process.pid,
      processStartTime:
        this.localStorageRepository.readProcessStartTime?.(process.pid) ?? null,
      commandName: process.argv[1] ?? process.argv[0] ?? 'unknown',
      acquiredAt: new Date().toISOString(),
    });
    if (!this.usesHardLinks()) {
      if (!this.localStorageRepository.tryCreateExclusive(lockPath)) return '';
      this.localStorageRepository.write(lockPath, record);
      return token;
    }
    const tempPath = `${lockPath}.${process.pid}.${randomUUID()}.tmp`;
    this.localStorageRepository.write(tempPath, record);
    const linked = this.createExclusiveLink(tempPath, lockPath);
    this.localStorageRepository.remove(tempPath);
    return linked ? token : '';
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
    if (
      !this.localStorageRepository.isProcessAlive ||
      !this.localStorageRepository.readProcessStartTime
    )
      return false;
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
  private isStale = (lockPath: string, now: () => number): boolean => {
    const mtimeMs = this.localStorageRepository.statMtimeMs(lockPath);
    return (
      mtimeMs !== null && now() - mtimeMs >= PROJECT_CACHE_LOCK_STALE_TIMEOUT_MS
    );
  };
  private tryTakeover = (
    lockPath: string,
    observedContent: string,
    record: ReturnType<LocalStorageCacheRepository['parseLockRecord']>,
    now: () => number,
    mayRetryAfterMarkerCleanup = true,
  ): boolean => {
    const markerPath = `${lockPath}.takeover`;
    const markerTemp = `${markerPath}.${process.pid}.${randomUUID()}.tmp`;
    const usesHardLink = this.usesHardLinks();
    if (usesHardLink)
      this.localStorageRepository.write(
        markerTemp,
        JSON.stringify({
          token: randomUUID(),
          pid: process.pid,
          processStartTime:
            this.localStorageRepository.readProcessStartTime?.(process.pid) ??
            null,
          acquiredAt: new Date().toISOString(),
        }),
      );
    if (!this.createExclusiveLink(markerTemp, markerPath)) {
      this.localStorageRepository.remove(markerTemp);
      const marker = this.parseLockRecord(
        this.localStorageRepository.readOrNull(markerPath),
      );
      const markerMtime = this.localStorageRepository.statMtimeMs(markerPath);
      const markerIsLeftBehind =
        (marker !== null && this.isDead(marker)) ||
        (markerMtime !== null &&
          now() - markerMtime >= PROJECT_CACHE_LOCK_STALE_TIMEOUT_MS);
      if (!markerIsLeftBehind) return false;
      // A marker whose taker died (or has been stuck past the stale timeout)
      // is cleared once, and the takeover is attempted again at once.
      this.localStorageRepository.remove(markerPath);
      return mayRetryAfterMarkerCleanup
        ? this.tryTakeover(lockPath, observedContent, record, now, false)
        : false;
    }
    if (!usesHardLink) this.localStorageRepository.remove(markerPath);
    this.localStorageRepository.remove(markerTemp);
    try {
      if (this.localStorageRepository.readOrNull(lockPath) !== observedContent)
        return false;
      this.localStorageRepository.remove(lockPath);
      return true;
    } finally {
      this.localStorageRepository.remove(markerPath);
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
  ): Promise<T> => {
    const dirPath = `${this.cachePath}/${key}`;
    const lockPath = `${dirPath}/.write.lock`;
    this.localStorageRepository.mkdir(dirPath);
    const deadline = now() + PROJECT_CACHE_LOCK_ACQUIRE_TIMEOUT_MS;
    let fencingToken: string;
    for (;;) {
      const acquiredToken = this.writeLockRecord(lockPath);
      if (acquiredToken) {
        fencingToken = acquiredToken;
        break;
      }
      const holderContent = this.localStorageRepository.readOrNull(lockPath);
      const holder = this.parseLockRecord(holderContent);
      if (holderContent !== null && holder !== null && this.isDead(holder)) {
        if (this.tryTakeover(lockPath, holderContent, holder, now)) continue;
      } else if (this.isStale(lockPath, now)) {
        this.localStorageRepository.remove(lockPath);
        continue;
      }
      if (now() >= deadline) {
        const mtimeMs = this.localStorageRepository.statMtimeMs(lockPath);
        const heldSeconds =
          mtimeMs === null
            ? 0
            : Math.max(0, Math.floor((now() - mtimeMs) / 1000));
        throw new Error(
          `Timed out waiting for project cache lock: ${key}; ${this.holderDescription(holderContent)} held=${heldSeconds}s`,
        );
      }
      await sleep(PROJECT_CACHE_LOCK_RETRY_DELAY_MS);
    }
    try {
      return await fn();
    } finally {
      const currentLockContent =
        this.localStorageRepository.readOrNull(lockPath);
      const currentRecord = this.parseLockRecord(currentLockContent);
      if (
        currentRecord?.token === fencingToken ||
        currentLockContent === fencingToken
      ) {
        this.localStorageRepository.remove(lockPath);
      }
    }
  };
  tryWithLock = async <T>(
    key: string,
    fn: () => Promise<T>,
  ): Promise<{ acquired: false } | { acquired: true; value: T }> => {
    const dirPath = `${this.cachePath}/${key}`;
    const lockPath = `${dirPath}/.write.lock`;
    this.localStorageRepository.mkdir(dirPath);
    let token = this.writeLockRecord(lockPath);
    if (!token) {
      const content = this.localStorageRepository.readOrNull(lockPath);
      const record = this.parseLockRecord(content);
      if (content !== null && record !== null && this.isDead(record)) {
        if (this.tryTakeover(lockPath, content, record, Date.now))
          token = this.writeLockRecord(lockPath);
      } else if (this.isStale(lockPath, Date.now)) {
        this.localStorageRepository.remove(lockPath);
        token = this.writeLockRecord(lockPath);
      }
    }
    if (!token) return { acquired: false };
    try {
      return { acquired: true, value: await fn() };
    } finally {
      const current = this.localStorageRepository.readOrNull(lockPath);
      if (this.parseLockRecord(current)?.token === token || current === token)
        this.localStorageRepository.remove(lockPath);
    }
  };
}
