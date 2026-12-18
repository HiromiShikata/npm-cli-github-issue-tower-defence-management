import type { InboundInterimReplyPending } from '../../entities/inboundMessage/InboundInterimReply';

export interface InboundInterimReplyStateRepository {
  readPending(): Promise<InboundInterimReplyPending[]>;
  writePending(entries: InboundInterimReplyPending[]): Promise<void>;
}
