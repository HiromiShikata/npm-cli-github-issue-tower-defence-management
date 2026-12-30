import {
  InboundStatusWakePendingRecord,
  InboundStatusWakePendingRepository,
} from '../../domain/usecases/adapter-interfaces/InboundStatusWakePendingRepository';
import { withInboundStateFileLock } from './inboundStateFileLock';
import {
  readJsonFileOrNull,
  writeJsonFileAtomically,
} from './inboundStateJsonFile';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isPendingRecord = (
  value: unknown,
): value is InboundStatusWakePendingRecord =>
  isRecord(value) &&
  typeof value.issueUrl === 'string' &&
  typeof value.commentedAtIso === 'string' &&
  (value.personToUs === null || typeof value.personToUs === 'boolean') &&
  isRecord(value.message) &&
  typeof value.message.messageId === 'string';

export class FileSystemInboundStatusWakePendingRepository implements InboundStatusWakePendingRepository {
  constructor(private readonly filePath: string) {}

  load = async (): Promise<InboundStatusWakePendingRecord[]> =>
    withInboundStateFileLock(this.filePath, async () => {
      const value = await readJsonFileOrNull(this.filePath);
      if (value === null) return [];
      if (!Array.isArray(value) || !value.every(isPendingRecord))
        throw new Error(
          `status wake pending file has an unexpected shape: ${this.filePath}`,
        );
      return value;
    });

  save = async (records: InboundStatusWakePendingRecord[]): Promise<void> =>
    withInboundStateFileLock(this.filePath, () =>
      writeJsonFileAtomically(this.filePath, records),
    );
}
