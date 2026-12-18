import type { InboundInterimReplyPending } from '../entities/inboundMessage/InboundInterimReply';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundInterimReplyStateRepository } from './adapter-interfaces/InboundInterimReplyStateRepository';
import type { InboundIssueStatusRepository } from './adapter-interfaces/InboundIssueStatusRepository';
import type { InboundThreadAnswerRepository } from './adapter-interfaces/InboundThreadAnswerRepository';
import type { InboundThreadAnswer } from '../entities/inboundMessage/InboundThreadAnswer';
import {
  inboundInterimReplyNoticeBodyOf,
  interimReplyDecisionOf,
  splitInterimReplyDue,
} from '../services/inboundMessage/inboundInterimReply';
import { isThreadAnsweredAfter } from '../services/inboundMessage/inboundThreadAnswer';
import { AWAITING_WORKSPACE_STATUS_NAME } from '../entities/WorkflowStatus';

export type RunInboundInterimReplyTimerResult = {
  removed: {
    issueUrl: string;
    threadKey: string;
    reason: 'answered' | 'closedOrNotFound' | 'otherStatus' | 'noticePosted';
  }[];
  retained: { issueUrl: string; threadKey: string; reason: 'preparation' }[];
  failed: { issueUrl: string; threadKey: string; reason: string }[];
};

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export class RunInboundInterimReplyTimerUseCase {
  constructor(
    private readonly dependencies: {
      interimReplyStateRepository: InboundInterimReplyStateRepository;
      threadAnswerRepository: InboundThreadAnswerRepository;
      issueStatusRepository: InboundIssueStatusRepository;
      taskRepository: Pick<InboundTaskRepository, 'commentOnTask'>;
      dueCommentTemplate: string | null;
    },
  ) {}

  async execute(input: {
    nowIso: string;
    dryRun: boolean;
  }): Promise<RunInboundInterimReplyTimerResult> {
    const dueCommentTemplate = this.dependencies.dueCommentTemplate;
    if (dueCommentTemplate === null)
      return { removed: [], retained: [], failed: [] };
    const pending =
      await this.dependencies.interimReplyStateRepository.readPending();
    const split = splitInterimReplyDue(pending, input.nowIso);
    const answers: InboundThreadAnswer[] =
      split.due.length === 0
        ? []
        : await this.dependencies.threadAnswerRepository.readAnswers();
    const result: RunInboundInterimReplyTimerResult = {
      removed: [],
      retained: [],
      failed: [],
    };
    const removedEntries = new Set<InboundInterimReplyPending>();
    for (const entry of split.due) {
      try {
        const answeredAfterReceipt = isThreadAnsweredAfter(
          answers,
          entry.threadKey,
          entry.receivedAtIso,
        );
        const issue = answeredAfterReceipt
          ? null
          : await this.dependencies.issueStatusRepository.readIssueStatus(
              entry.issueUrl,
            );
        const decision = interimReplyDecisionOf({
          answeredAfterReceipt,
          issue,
        });
        if (decision.kind === 'remove') {
          removedEntries.add(entry);
          result.removed.push({
            issueUrl: entry.issueUrl,
            threadKey: entry.threadKey,
            reason: decision.reason,
          });
        } else if (decision.kind === 'postNotice') {
          if (!input.dryRun) {
            await this.dependencies.taskRepository.commentOnTask(
              entry.issueUrl,
              inboundInterimReplyNoticeBodyOf(
                entry.dueAtIso,
                dueCommentTemplate,
              ),
            );
            await this.dependencies.issueStatusRepository.updateIssueStatus(
              entry.issueUrl,
              AWAITING_WORKSPACE_STATUS_NAME,
            );
          }
          removedEntries.add(entry);
          result.removed.push({
            issueUrl: entry.issueUrl,
            threadKey: entry.threadKey,
            reason: 'noticePosted',
          });
        } else {
          result.retained.push({
            issueUrl: entry.issueUrl,
            threadKey: entry.threadKey,
            reason: decision.reason,
          });
        }
      } catch (error) {
        result.failed.push({
          issueUrl: entry.issueUrl,
          threadKey: entry.threadKey,
          reason: reasonOf(error),
        });
      }
    }
    if (!input.dryRun)
      await this.dependencies.interimReplyStateRepository.writePending(
        pending.filter((entry) => !removedEntries.has(entry)),
      );
    return result;
  }
}
