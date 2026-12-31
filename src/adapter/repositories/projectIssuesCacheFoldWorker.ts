import path from 'node:path';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import {
  LocalStorageCacheRepository,
  ProjectCacheLockBusyError,
} from './LocalStorageCacheRepository';
import { LocalStorageRepository } from './LocalStorageRepository';
import {
  ProjectIssuesCacheDependencies,
  ProjectIssuesCacheRepository,
} from './ProjectIssuesCacheRepository';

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
  void runProjectCacheFold({
    cachePath: options.cachePath,
    key: options.key,
  }).then((result) => {
    parentPort?.postMessage(result);
  });
}
