import type { InboundInterimReplyPending } from '../entities/inboundMessage/InboundInterimReply';
import type { InboundInterimReplyStateRepository } from './adapter-interfaces/InboundInterimReplyStateRepository';

export type ScheduleInboundInterimReplyResult = {
  entry: InboundInterimReplyPending;
  written: boolean;
};

export class ScheduleInboundInterimReplyUseCase {
  constructor(
    private readonly dependencies: {
      interimReplyStateRepository: InboundInterimReplyStateRepository;
    },
  ) {}

  async execute(input: {
    issueUrl: string;
    threadKey: string;
    receivedAtIso: string;
    dueAtIso: string;
    dryRun: boolean;
  }): Promise<ScheduleInboundInterimReplyResult> {
    throw new Error('not implemented');
  }
}
