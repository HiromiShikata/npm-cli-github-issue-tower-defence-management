import type { InboundTriageRecord } from '../../entities/inboundMessage/InboundTriageRecord';
export interface InboundTriageLogRepository {
  append(records: InboundTriageRecord[]): Promise<void>;
  readAll(): Promise<InboundTriageRecord[]>;
}
