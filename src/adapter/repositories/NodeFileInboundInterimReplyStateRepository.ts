import type { InboundInterimReplyPending } from '../../domain/entities/inboundMessage/InboundInterimReply';
import type { InboundInterimReplyStateRepository } from '../../domain/usecases/adapter-interfaces/InboundInterimReplyStateRepository';

export class NodeFileInboundInterimReplyStateRepository implements InboundInterimReplyStateRepository {
  constructor(private readonly filePath: string) {}

  async readPending(): Promise<InboundInterimReplyPending[]> {
    throw new Error('not implemented');
  }

  async writePending(entries: InboundInterimReplyPending[]): Promise<void> {
    throw new Error('not implemented');
  }
}
