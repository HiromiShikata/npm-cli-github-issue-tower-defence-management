import type { InboundInterimReplyPending } from '../entities/inboundMessage/InboundInterimReply';
import type { InboundMessageSource } from '../entities/inboundMessage/InboundTriageRecord';
import type { InboundInterimReplyStateRepository } from './adapter-interfaces/InboundInterimReplyStateRepository';
import { inboundInterimReplyScheduleOf } from '../services/inboundMessage/inboundInterimReply';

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
    messageSource?: InboundMessageSource;
    dryRun: boolean;
  }): Promise<ScheduleInboundInterimReplyResult> {
    const entry = inboundInterimReplyScheduleOf(input);
    if (input.dryRun) return { entry, written: false };
    await this.dependencies.interimReplyStateRepository.upsertPending(entry);
    return { entry, written: true };
  }
}
