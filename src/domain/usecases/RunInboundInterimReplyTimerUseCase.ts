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
    const removedEntries: InboundInterimReplyPending[] = [];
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
          removedEntries.push(entry);
          result.removed.push({
            issueUrl: entry.issueUrl,
            threadKey: entry.threadKey,
            reason: decision.reason,
          });
        } else if (decision.kind === 'postNotice') {
          if (!input.dryRun) {
            // The status moves first: when it fails, no notice is posted and
            // the reservation stays, so the next run retries without repeating
            // a comment. A failed comment after the move is reported as failed
            // and the reservation is then dropped by the next run.
            await this.dependencies.issueStatusRepository.updateIssueStatus(
              entry.issueUrl,
              AWAITING_WORKSPACE_STATUS_NAME,
            );
            await this.dependencies.taskRepository.commentOnTask(
              entry.issueUrl,
              inboundInterimReplyNoticeBodyOf(
                entry.dueAtIso,
                dueCommentTemplate,
              ),
            );
          }
          removedEntries.push(entry);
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
    if (!input.dryRun && removedEntries.length > 0)
      await this.dependencies.interimReplyStateRepository.removePending(
        removedEntries,
      );
    return result;
  }
}
