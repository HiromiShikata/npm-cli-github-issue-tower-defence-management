import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { FileSystemConsoleTabsRepository } from '../handlers/FileSystemConsoleTabsRepository';
import type { IssueUpdate } from '../../../domain/entities/IssueUpdate';

export type SyncOperation =
  | { method: 'listRepositoryNamesWithOwner'; args: [] }
  | { method: 'readIssueUpdateWatermark'; args: [string] }
  | { method: 'patchIssueUpdates'; args: [IssueUpdate[]] }
  | { method: 'writeIssueUpdateWatermarks'; args: [ReadonlyMap<string, Date>] };
export type SyncRequest = SyncOperation & { id: number; pjcode: string };

export const createSyncHandler = (consoleDataOutputDir: string) => {
  const repositories = new Map<string, FileSystemConsoleTabsRepository>();
  return (request: SyncRequest): unknown => {
    let repository = repositories.get(request.pjcode);
    if (!repository) {
      repository = new FileSystemConsoleTabsRepository(
        consoleDataOutputDir,
        request.pjcode,
      );
      repositories.set(request.pjcode, repository);
    }
    switch (request.method) {
      case 'listRepositoryNamesWithOwner':
        return repository.listRepositoryNamesWithOwner();
      case 'readIssueUpdateWatermark':
        return repository.readIssueUpdateWatermark(request.args[0]);
      case 'patchIssueUpdates':
        return repository.patchIssueUpdates(request.args[0]);
      case 'writeIssueUpdateWatermarks':
        return repository.writeIssueUpdateWatermarks(request.args[0]);
    }
  };
};

const options: unknown = workerData;
if (
  !isMainThread &&
  typeof options === 'object' &&
  options !== null &&
  'consoleListItemUpdateSync' in options &&
  options.consoleListItemUpdateSync === true &&
  'consoleDataOutputDir' in options &&
  typeof options.consoleDataOutputDir === 'string'
) {
  const handle = createSyncHandler(options.consoleDataOutputDir);
  parentPort?.on('message', (request: SyncRequest) => {
    try {
      parentPort?.postMessage({
        id: request.id,
        ok: true,
        value: handle(request),
      });
    } catch (error) {
      parentPort?.postMessage({
        id: request.id,
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
}
