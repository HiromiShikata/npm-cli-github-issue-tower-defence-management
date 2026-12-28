import type { InboundTriageRecord } from '../../domain/entities/inboundMessage/InboundTriageRecord';
import type { InboundTriageLogRepository } from '../../domain/usecases/adapter-interfaces/InboundTriageLogRepository';
import { inboundMessageKeyOf } from '../../domain/services/inboundMessage/inboundTaskComment';
import {
  readJsonFileOrNull,
  writeJsonFileAtomically,
} from './inboundStateJsonFile';
import { withInboundStateFileLock } from './inboundStateFileLock';
const isRecords = (
  value: unknown,
): value is { records: InboundTriageRecord[] } =>
  typeof value === 'object' &&
  value !== null &&
  'records' in value &&
  Array.isArray(value.records);
const recordsOf = (value: unknown, filePath: string): InboundTriageRecord[] => {
  if (value === null) return [];
  if (!isRecords(value))
    throw new Error(`inbound triage log has an unexpected shape: ${filePath}`);
  return value.records;
};
export class NodeFileInboundTriageLogRepository implements InboundTriageLogRepository {
  constructor(private readonly filePath: string) {}
  async readAll(): Promise<InboundTriageRecord[]> {
    return recordsOf(await readJsonFileOrNull(this.filePath), this.filePath);
  }
  async append(records: InboundTriageRecord[]): Promise<void> {
    await withInboundStateFileLock(
      this.filePath,
      async () => {
        const existingRecords = await this.readAll();
        const existingKeys = new Set(
          existingRecords.map(({ message }) => inboundMessageKeyOf(message)),
        );
        const recordsToAppend = records.filter((record) => {
          const messageKey = inboundMessageKeyOf(record.message);
          if (existingKeys.has(messageKey)) return false;
          existingKeys.add(messageKey);
          return true;
        });
        await writeJsonFileAtomically(this.filePath, {
          records: [...existingRecords, ...recordsToAppend],
        });
      },
      'inbound triage log lock',
    );
  }
}
