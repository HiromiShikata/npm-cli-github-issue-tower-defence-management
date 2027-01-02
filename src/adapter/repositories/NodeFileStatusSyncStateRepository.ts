import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  IssueStatusEntry,
  StatusTransitionSyncState,
  StatusTransitionSyncStateRepository,
} from '../../domain/usecases/adapter-interfaces/StatusTransitionSyncStateRepository';

const isIssueStatusEntry = (value: unknown): value is IssueStatusEntry =>
  typeof value === 'object' &&
  value !== null &&
  'status' in value &&
  (value.status === null || typeof value.status === 'string') &&
  'statusEnteredAt' in value &&
  (value.statusEnteredAt === null || typeof value.statusEnteredAt === 'string');

const isStatusByIssueUrl = (
  value: unknown,
): value is Record<string, IssueStatusEntry> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every(isIssueStatusEntry);

const parseStatusTransitionSyncState = (
  content: string,
): StatusTransitionSyncState => {
  const value: unknown = JSON.parse(content);
  if (
    typeof value !== 'object' ||
    value === null ||
    !('pendingIssueUrls' in value) ||
    !Array.isArray(value.pendingIssueUrls) ||
    !value.pendingIssueUrls.every((url) => typeof url === 'string')
  ) {
    throw new Error(`Invalid status transition sync state: ${content}`);
  }
  const statusByIssueUrl: unknown =
    'statusByIssueUrl' in value ? value.statusByIssueUrl : {};
  if (!isStatusByIssueUrl(statusByIssueUrl)) {
    throw new Error(`Invalid status transition sync state: ${content}`);
  }
  return {
    pendingIssueUrls: value.pendingIssueUrls,
    statusByIssueUrl,
  };
};

const isMissingFileError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  error.code === 'ENOENT';

export class NodeFileStatusSyncStateRepository implements StatusTransitionSyncStateRepository {
  constructor(private readonly filePath: string) {}

  read = async (): Promise<StatusTransitionSyncState> => {
    let content: string;
    try {
      content = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if (isMissingFileError(error)) {
        return {
          pendingIssueUrls: [],
          statusByIssueUrl: {},
        };
      }
      throw error;
    }
    return parseStatusTransitionSyncState(content);
  };

  write = async (state: StatusTransitionSyncState): Promise<void> => {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(
        temporaryPath,
        `${JSON.stringify(state, null, 2)}\n`,
        'utf8',
      );
      await rename(temporaryPath, this.filePath);
    } catch (error) {
      await rm(temporaryPath, { force: true });
      throw error;
    }
  };
}
