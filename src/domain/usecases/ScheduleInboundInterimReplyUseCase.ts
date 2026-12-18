import type { InboundInterimReplyPending } from '../entities/inboundMessage/InboundInterimReply';
import type { InboundInterimReplyStateRepository } from './adapter-interfaces/InboundInterimReplyStateRepository';
import {
  inboundInterimReplyScheduleOf,
  upsertInboundInterimReplyPending,
} from '../services/inboundMessage/inboundInterimReply';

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
    const entry = inboundInterimReplyScheduleOf(input);
    if (input.dryRun) return { entry, written: false };
    const pending =
      await this.dependencies.interimReplyStateRepository.readPending();
    await this.dependencies.interimReplyStateRepository.writePending(
      upsertInboundInterimReplyPending(pending, entry),
    );
    return { entry, written: true };
  }
}
