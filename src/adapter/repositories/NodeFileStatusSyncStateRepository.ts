import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  StatusTransitionSyncState,
  StatusTransitionSyncStateRepository,
} from '../../domain/usecases/adapter-interfaces/StatusTransitionSyncStateRepository';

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
  return { pendingIssueUrls: value.pendingIssueUrls };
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
        return { pendingIssueUrls: [] };
      }
      throw error;
    }
    return parseStatusTransitionSyncState(content);
  };

  write = async (state: StatusTransitionSyncState): Promise<void> => {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await writeFile(
      this.filePath,
      `${JSON.stringify(state, null, 2)}\n`,
      'utf8',
    );
  };
}
