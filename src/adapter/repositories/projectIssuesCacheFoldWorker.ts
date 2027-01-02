import path from 'node:path';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import {
  LocalStorageCacheRepository,
  ProjectCacheLockBusyError,
} from './LocalStorageCacheRepository';
import { LocalStorageRepository } from './LocalStorageRepository';
import {
  CachedProjectIssues,
  foldCachedWithPendingChanges,
  PendingPatchEntry,
  ProjectIssuesCacheDependencies,
  ProjectIssuesCacheRepository,
} from './ProjectIssuesCacheRepository';

type CacheFingerprint = Awaited<
  ReturnType<ProjectIssuesCacheDependencies['getSingleFingerprint']>
>;
export type FullBoardWriteRequest = {
  cached: CachedProjectIssues;
  pendingFileNamesBeforeFetch: string[];
  knownPendingFileNames: string[];
  expectedFingerprint: CacheFingerprint;
};
export type FullBoardWriteResult = {
  fingerprint: CacheFingerprint;
  mergedUnknownChanges: boolean;
  takenInPendingFileNames: string[] | undefined;
  storedValues: Record<string, unknown>;
  changesMadeSinceFetchStarted: PendingPatchEntry[];
};

export const CACHE_CHANGED_BEFORE_FULL_BOARD_WRITE_MESSAGE =
  'Cache changed before full-board write; next sync must retry';

export const isCacheChangedBeforeFullBoardWriteError = (
  error: unknown,
): boolean =>
  error instanceof Error &&
  error.message === CACHE_CHANGED_BEFORE_FULL_BOARD_WRITE_MESSAGE;

export const runFullBoardWrite = async (
  storage: ProjectIssuesCacheDependencies,
  key: string,
  request: FullBoardWriteRequest,
): Promise<FullBoardWriteResult> => {
  const repository = new ProjectIssuesCacheRepository(storage);
  return storage.withLock(key, () =>
    repository.withoutLock(key.slice('allIssues-'.length), async (session) => {
      const fingerprint = await storage.getSingleFingerprint(key);
      const expected = request.expectedFingerprint;
      if (
        expected != null &&
        (fingerprint == null ||
          fingerprint.inode !== expected.inode ||
          fingerprint.size !== expected.size ||
          fingerprint.mtimeNs !== expected.mtimeNs ||
          fingerprint.ctimeNs !== expected.ctimeNs)
      )
        throw new Error(CACHE_CHANGED_BEFORE_FULL_BOARD_WRITE_MESSAGE);
      const pendingFileNames = await session.readPendingFileNames();
      const changesMadeSinceFetchStarted = session.changesMadeSinceFetchStarted(
        new Set(request.pendingFileNamesBeforeFetch),
      );
      const merged = foldCachedWithPendingChanges(
        request.cached,
        changesMadeSinceFetchStarted,
      );
      const takenInPendingFileNames = await session.write(merged);
      const storedValues: Record<string, unknown> = {};
      for (const [name, value] of Object.entries(merged))
        if (name !== 'issues') storedValues[name] = value;
      return {
        fingerprint: await storage.getSingleFingerprint(key),
        mergedUnknownChanges: [...pendingFileNames].some(
          (name) => !request.knownPendingFileNames.includes(name),
        ),
        takenInPendingFileNames,
        storedValues,
        changesMadeSinceFetchStarted,
      };
    }),
  );
};

type FullBoardMessage =
  | ({ kind: 'start'; metadata: Omit<CachedProjectIssues, 'issues'> } & Omit<
      FullBoardWriteRequest,
      'cached'
    >)
  | { kind: 'issues'; issues: CachedProjectIssues['issues'] }
  | { kind: 'finish' };

export type FoldOutcome =
  | { status: 'folded'; appliedFileNames: string[] }
  | { status: 'lock-busy' }
  | { status: 'base-absent' };

type FoldOptions = { cachePath: string; key: string };

export const shouldRunFoldInProcess = (moduleFileName: string): boolean =>
  path.extname(moduleFileName) === '.ts';

export const resolveFoldWorkerPath = (moduleFileName: string): string =>
  path.join(
    path.dirname(moduleFileName),
    'projectIssuesCacheFoldWorker' + path.extname(moduleFileName),
  );

export const runFoldWithStorage = async (
  storage: ProjectIssuesCacheDependencies,
  key: string,
): Promise<FoldOutcome> => {
  const repository = new ProjectIssuesCacheRepository(storage);
  try {
    return await storage.withLock(
      key,
      () =>
        repository.withoutLock(
          key.slice('allIssues-'.length),
          async (session) => {
            const { raw, pendingFileNames } =
              await session.readRawWithStoredItemIds();
            if (raw === null) return { status: 'base-absent' };
            if (pendingFileNames.size > 0) await session.writeRaw(raw);
            return {
              status: 'folded',
              appliedFileNames: [...pendingFileNames],
            };
          },
        ),
      undefined,
      undefined,
      0,
    );
  } catch (error) {
    if (error instanceof ProjectCacheLockBusyError)
      return { status: 'lock-busy' };
    throw error;
  }
};

export const runProjectCacheFold = ({
  cachePath,
  key,
}: FoldOptions): Promise<FoldOutcome> =>
  runFoldWithStorage(
    new LocalStorageCacheRepository(new LocalStorageRepository(), cachePath),
    key,
  );

const options: unknown = workerData;
if (
  !isMainThread &&
  typeof options === 'object' &&
  options !== null &&
  'projectCacheFold' in options &&
  options.projectCacheFold === true
) {
  if (
    typeof options !== 'object' ||
    options === null ||
    !('cachePath' in options) ||
    typeof options.cachePath !== 'string' ||
    !('key' in options) ||
    typeof options.key !== 'string'
  )
    throw new Error('Invalid project cache fold worker data');
  if ('fullBoardMessages' in options && options.fullBoardMessages === true) {
    const storage = new LocalStorageCacheRepository(
      new LocalStorageRepository(),
      options.cachePath,
    );
    const key = options.key;
    let request: FullBoardWriteRequest | null = null;
    const receive = (message: FullBoardMessage): void => {
      if (message.kind === 'start') {
        request = {
          cached: { ...message.metadata, issues: [] },
          pendingFileNamesBeforeFetch: message.pendingFileNamesBeforeFetch,
          knownPendingFileNames: message.knownPendingFileNames,
          expectedFingerprint: message.expectedFingerprint,
        };
      } else if (message.kind === 'issues') {
        if (request === null || message.issues.length > 500)
          throw new Error('Invalid full-board issue batch');
        request.cached.issues.push(...message.issues);
      } else {
        if (request === null) throw new Error('Missing full-board metadata');
        parentPort?.off('message', receive);
        void runFullBoardWrite(storage, key, request).then((result) => {
          parentPort?.postMessage(result);
          parentPort?.close();
        });
      }
    };
    parentPort?.on('message', receive);
  } else {
    void runProjectCacheFold({
      cachePath: options.cachePath,
      key: options.key,
    }).then((result) => {
      parentPort?.postMessage(result);
    });
  }
}
