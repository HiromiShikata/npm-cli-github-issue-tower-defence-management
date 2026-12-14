import type {
  InboundPendingIngestRecordRepository,
  PendingIngestRecord,
} from '../../domain/usecases/adapter-interfaces/InboundPendingIngestRecordRepository';
import {
  readJsonFileOrNull,
  writeJsonFileAtomically,
} from './inboundStateJsonFile';

const isRecords = (value: unknown): value is PendingIngestRecord[] =>
  Array.isArray(value);

export class NodeFileInboundPendingIngestRecordRepository implements InboundPendingIngestRecordRepository {
  constructor(private readonly filePath: string) {}

  async load(): Promise<PendingIngestRecord[]> {
    const value = await readJsonFileOrNull(this.filePath);
    if (value === null) return [];
    if (!isRecords(value))
      throw new Error(
        `inbound ingest retry queue has an unexpected shape: ${this.filePath}`,
      );
    return value;
  }

  async save(records: unknown[]): Promise<void> {
    await writeJsonFileAtomically(this.filePath, records);
  }
}
