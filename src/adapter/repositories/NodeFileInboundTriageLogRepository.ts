import type { InboundTriageRecord } from '../../domain/entities/inboundMessage/InboundTriageRecord';
import type { InboundTriageLogRepository } from '../../domain/usecases/adapter-interfaces/InboundTriageLogRepository';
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
        await writeJsonFileAtomically(this.filePath, {
          records: [...(await this.readAll()), ...records],
        });
      },
      'inbound triage log lock',
    );
  }
}
