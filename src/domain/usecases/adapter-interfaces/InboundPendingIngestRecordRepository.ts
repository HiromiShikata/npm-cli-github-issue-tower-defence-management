import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import type { InboundMessageOutcome } from '../ProcessInboundMessagesUseCase';

export type PendingIngestRecord = {
  outcomes: InboundMessageOutcome[];
  messages: InboundMessage[];
  nowIso: string;
  markedMessageKey?: string;
};

export interface InboundPendingIngestRecordRepository {
  load(): Promise<PendingIngestRecord[]>;
  save(records: PendingIngestRecord[]): Promise<void>;
}
