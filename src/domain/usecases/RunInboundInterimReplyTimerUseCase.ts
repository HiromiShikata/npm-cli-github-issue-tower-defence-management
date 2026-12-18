import type { InboundInterimReplyPending } from '../entities/inboundMessage/InboundInterimReply';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundInterimReplyStateRepository } from './adapter-interfaces/InboundInterimReplyStateRepository';
import type { InboundIssueStatusRepository } from './adapter-interfaces/InboundIssueStatusRepository';
import type { InboundThreadAnswerRepository } from './adapter-interfaces/InboundThreadAnswerRepository';

export type RunInboundInterimReplyTimerResult = {
  removed: {
    issueUrl: string;
    threadKey: string;
    reason: 'answered' | 'closedOrNotFound' | 'otherStatus' | 'noticePosted';
  }[];
  retained: { issueUrl: string; threadKey: string; reason: 'preparation' }[];
  failed: { issueUrl: string; threadKey: string; reason: string }[];
};

export class RunInboundInterimReplyTimerUseCase {
  constructor(
    private readonly dependencies: {
      interimReplyStateRepository: InboundInterimReplyStateRepository;
      threadAnswerRepository: InboundThreadAnswerRepository;
      issueStatusRepository: InboundIssueStatusRepository;
      taskRepository: Pick<InboundTaskRepository, 'commentOnTask'>;
    },
  ) {}

  async execute(input: {
    nowIso: string;
    dryRun: boolean;
  }): Promise<RunInboundInterimReplyTimerResult> {
    throw new Error('not implemented');
  }
}
