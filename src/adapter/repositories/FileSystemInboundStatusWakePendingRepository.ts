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
  typeof value.askCount === 'number' &&
  (value.notBeforeIso === null || typeof value.notBeforeIso === 'string') &&
  (value.personToUs === null || typeof value.personToUs === 'boolean') &&
  isRecord(value.message) &&
  typeof value.message.messageId === 'string';

export class FileSystemInboundStatusWakePendingRepository implements InboundStatusWakePendingRepository {
  constructor(private readonly filePath: string) {}

  private readLocked = async (): Promise<InboundStatusWakePendingRecord[]> => {
    const value = await readJsonFileOrNull(this.filePath);
    if (value === null) return [];
    if (!Array.isArray(value) || !value.every(isPendingRecord))
      throw new Error(
        `status wake pending file has an unexpected shape: ${this.filePath}`,
      );
    return value;
  };

  load = async (): Promise<InboundStatusWakePendingRecord[]> =>
    withInboundStateFileLock(this.filePath, () => this.readLocked());

  update = async (
    change: (
      records: InboundStatusWakePendingRecord[],
    ) => InboundStatusWakePendingRecord[],
  ): Promise<void> =>
    withInboundStateFileLock(this.filePath, async () => {
      const next = change(await this.readLocked());
      await writeJsonFileAtomically(this.filePath, next);
    });
}
