import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { StatusTransitionRecord } from '../../domain/entities/StatusTransition';
import type { StatusTransitionLog } from '../../domain/usecases/adapter-interfaces/StatusTransitionLog';

const parseStatusTransitionRecordLine = (
  line: string,
): StatusTransitionRecord => {
  const value: unknown = JSON.parse(line);
  if (
    typeof value !== 'object' ||
    value === null ||
    !('issueUrl' in value) ||
    !('fromStatus' in value) ||
    !('toStatus' in value) ||
    !('transitionedAt' in value) ||
    typeof value.issueUrl !== 'string' ||
    typeof value.fromStatus !== 'string' ||
    typeof value.toStatus !== 'string' ||
    typeof value.transitionedAt !== 'string'
  ) {
    throw new Error(`Invalid status transition record line: ${line}`);
  }
  return {
    issueUrl: value.issueUrl,
    fromStatus: value.fromStatus,
    toStatus: value.toStatus,
    transitionedAt: value.transitionedAt,
  };
};

const isMissingFileError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  error.code === 'ENOENT';

export class NodeFileStatusTransitionLog implements StatusTransitionLog {
  constructor(private readonly filePath: string) {}

  readAll = async (): Promise<StatusTransitionRecord[]> => {
    let content: string;
    try {
      content = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if (isMissingFileError(error)) {
        return [];
      }
      throw error;
    }
    return content
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map(parseStatusTransitionRecordLine);
  };

  append = async (records: StatusTransitionRecord[]): Promise<void> => {
    if (records.length === 0) {
      return;
    }
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await appendFile(
      this.filePath,
      records.map((record) => `${JSON.stringify(record)}\n`).join(''),
      'utf8',
    );
  };
}
