import type { InboundInterimReplyPending } from '../entities/inboundMessage/InboundInterimReply';
import type { InboundMessageSource } from '../entities/inboundMessage/InboundTriageRecord';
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
import { spaceNameOfThreadName } from '../services/inboundMessage/inboundThreadKey';
import {
  InboundChatSpaceLookupError,
  type InboundChatSpaceRepository,
} from './adapter-interfaces/InboundChatSpaceRepository';
import { AWAITING_WORKSPACE_STATUS_NAME } from '../entities/WorkflowStatus';

export type RunInboundInterimReplyTimerResult = {
  woken: {
    issueUrl: string;
    threadKey: string;
    previousStatus: string | null;
    reason: 'interimReplyTimer';
    messageSource: InboundMessageSource | null;
    recordedAtIso: string;
  }[];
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

const spaceNameOfThreadKey = (threadKey: string): string | null =>
  threadKey.startsWith('directMessageSpace:')
    ? threadKey.slice('directMessageSpace:'.length)
    : spaceNameOfThreadName(threadKey);

const isPermanentChatSpaceLookupError = (
  error: unknown,
): error is InboundChatSpaceLookupError =>
  error instanceof Error &&
  'retryable' in error &&
  'status' in error &&
  (typeof error.status === 'number' || error.status === null) &&
  error.retryable === false;

const isChatSpaceLookupError = (
  error: unknown,
): error is InboundChatSpaceLookupError =>
  error instanceof Error &&
  'spaceName' in error &&
  typeof error.spaceName === 'string' &&
  'status' in error &&
  (typeof error.status === 'number' || error.status === null);

export class RunInboundInterimReplyTimerUseCase {
  constructor(
    private readonly dependencies: {
      interimReplyStateRepository: InboundInterimReplyStateRepository;
      threadAnswerRepository: InboundThreadAnswerRepository;
      issueStatusRepository: InboundIssueStatusRepository;
      taskRepository: Pick<InboundTaskRepository, 'commentOnTask'>;
      dueCommentTemplate: string | null;
      chatSpaceRepository?: InboundChatSpaceRepository;
      errorSink?: (error: unknown) => void;
    },
  ) {}

  private async isAnsweredInDirectMessageSpace(
    answers: InboundThreadAnswer[],
    entry: InboundInterimReplyPending,
  ): Promise<boolean> {
    const spaceName = spaceNameOfThreadKey(entry.threadKey);
    if (spaceName === null) return false;
    const answeredLaterInSpace = answers.some(
      (answer) =>
        spaceNameOfThreadName(answer.threadKey) === spaceName &&
        Date.parse(answer.answeredAtIso) > Date.parse(entry.receivedAtIso),
    );
    if (!answeredLaterInSpace) return false;
    const repository = this.dependencies.chatSpaceRepository;
    if (repository === undefined) return false;
    try {
      return await repository.isDirectMessageSpace(spaceName);
    } catch (error) {
      if (!isPermanentChatSpaceLookupError(error)) throw error;
      this.dependencies.errorSink?.(
        new Error(
          `Chat space lookup failed for ${error.spaceName} with status ${error.status}`,
          { cause: error },
        ),
      );
      return false;
    }
  }

  async execute(input: {
    nowIso: string;
    dryRun: boolean;
  }): Promise<RunInboundInterimReplyTimerResult> {
    const dueCommentTemplate = this.dependencies.dueCommentTemplate;
    if (dueCommentTemplate === null)
      return { woken: [], removed: [], retained: [], failed: [] };
    const pending =
      await this.dependencies.interimReplyStateRepository.readPending();
    const split = splitInterimReplyDue(pending, input.nowIso);
    const answers: InboundThreadAnswer[] =
      split.due.length === 0
        ? []
        : await this.dependencies.threadAnswerRepository.readAnswers();
    const result: RunInboundInterimReplyTimerResult = {
      woken: [],
      removed: [],
      retained: [],
      failed: [],
    };
    const removedEntries: InboundInterimReplyPending[] = [];
    for (const entry of split.due) {
      try {
        const answeredAfterReceipt =
          isThreadAnsweredAfter(
            answers,
            entry.threadKey,
            entry.receivedAtIso,
          ) || (await this.isAnsweredInDirectMessageSpace(answers, entry));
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
            // The notice is posted once: the reservation records that it was
            // posted before the status move. A failed status move keeps the
            // reservation, so the next run retries only the move.
            if (entry.noticePostedAtIso === undefined) {
              await this.dependencies.taskRepository.commentOnTask(
                entry.issueUrl,
                inboundInterimReplyNoticeBodyOf(
                  entry.dueAtIso,
                  dueCommentTemplate,
                ),
              );
              await this.dependencies.interimReplyStateRepository.markNoticePosted(
                entry,
                input.nowIso,
              );
            }
            await this.dependencies.issueStatusRepository.updateIssueStatus(
              entry.issueUrl,
              AWAITING_WORKSPACE_STATUS_NAME,
            );
            await this.dependencies.interimReplyStateRepository.removePending([
              entry,
            ]);
          }
          result.removed.push({
            issueUrl: entry.issueUrl,
            threadKey: entry.threadKey,
            reason: 'noticePosted',
          });
          result.woken.push({
            issueUrl: entry.issueUrl,
            threadKey: entry.threadKey,
            previousStatus: issue?.status ?? null,
            reason: 'interimReplyTimer',
            messageSource: entry.messageSource ?? null,
            recordedAtIso: entry.receivedAtIso,
          });
        } else {
          result.retained.push({
            issueUrl: entry.issueUrl,
            threadKey: entry.threadKey,
            reason: decision.reason,
          });
        }
      } catch (error) {
        if (isChatSpaceLookupError(error)) {
          this.dependencies.errorSink?.(
            new Error(
              `Chat space lookup failed for ${error.spaceName} with status ${error.status}`,
              { cause: error },
            ),
          );
        } else {
          this.dependencies.errorSink?.(error);
        }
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
