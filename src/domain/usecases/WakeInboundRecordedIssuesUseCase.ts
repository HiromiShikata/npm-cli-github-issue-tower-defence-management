import { AWAITING_WORKSPACE_STATUS_NAME } from '../entities/WorkflowStatus';
import type {
  InboundMessageSource,
  InboundWakePending,
  InboundWakeReason,
} from '../entities/inboundMessage/InboundTriageRecord';
import {
  splitWakePendingDue,
  wakeDecisionOf,
} from '../services/inboundMessage/inboundWakeSelection';
import { hasAgentReportPrefix, isAgentReportBody } from './isAgentReportBody';
export type WakeInboundRecordedIssuesResult = {
  woken: {
    issueUrl: string;
    previousStatus: string | null;
    reason: InboundWakeReason | null;
    messageSource: InboundMessageSource | null;
    recordedAtIso: string;
  }[];
  skipped: { issueUrl: string; reason: string }[];
  failed: { issueUrl: string; reason: string }[];
};
const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const containsAnyForm = (content: string, forms: string[]): boolean =>
  forms.some((form) => content.includes(form));

const isAgentReportAfter = (
  comment: unknown,
  afterIso: string,
  quotedSentAtForms: string[],
): boolean =>
  typeof comment === 'object' &&
  comment !== null &&
  'content' in comment &&
  typeof comment.content === 'string' &&
  'createdAt' in comment &&
  comment.createdAt instanceof Date &&
  comment.createdAt.getTime() > Date.parse(afterIso) &&
  hasAgentReportPrefix(comment.content) &&
  isAgentReportBody(comment.content) &&
  containsAnyForm(comment.content, quotedSentAtForms);

const sentAtIsoPattern = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?Z$/;

const quotedSentAtFormsOf = (
  messageSource: InboundMessageSource | undefined,
): string[] => {
  if (!messageSource?.sentAtIso) return [];
  const shape = sentAtIsoPattern.exec(messageSource.sentAtIso);
  if (shape === null) return [];
  return [messageSource.sentAtIso, `${shape[1]}Z`];
};

const recordCommentTimeOf = (
  comments: unknown[],
  messageSource: InboundMessageSource | undefined,
): Date | null => {
  if (!messageSource?.sentAtIso) return null;
  const channelLine = `Channel: ${messageSource.channel}`;
  const sentAtLine = `Sent at (UTC): ${messageSource.sentAtIso}`;
  const matchingTimes = comments.flatMap((comment) => {
    if (
      typeof comment !== 'object' ||
      comment === null ||
      !('content' in comment) ||
      typeof comment.content !== 'string' ||
      !('createdAt' in comment) ||
      !(comment.createdAt instanceof Date)
    )
      return [];
    const lines = comment.content.split(/\r?\n/);
    return lines.includes(channelLine) && lines.includes(sentAtLine)
      ? [comment.createdAt]
      : [];
  });
  if (matchingTimes.length === 0) return null;
  return matchingTimes.reduce((earliest, current) =>
    current.getTime() < earliest.getTime() ? current : earliest,
  );
};

const hasSentAt = (entry: InboundWakePending): boolean =>
  Boolean(entry.messageSource?.sentAtIso);

export class WakeInboundRecordedIssuesUseCase {
  constructor(
    private readonly dependencies: {
      wakeStateRepository: {
        readPending(): Promise<InboundWakePending[]>;
        updatePending(input: {
          remove: InboundWakePending[];
          replace: InboundWakePending[];
        }): Promise<void>;
      };
      projectRepository: {
        findProjectIdByUrl(projectUrl: string): Promise<string | null>;
        getProject(projectId: string): Promise<{
          id: string;
          status: { statuses: { id: string; name: string }[] };
          nextActionHour: { fieldId: string } | null;
          nextActionDate: { fieldId: string } | null;
        } | null>;
      };
      issueRepository: {
        getAllIssues(projectId: string): Promise<{
          issues: {
            url: string;
            status: string | null;
            isClosed: boolean;
            isPr: boolean;
            nextActionHour: number | null;
            nextActionDate: Date | null;
          }[];
        }>;
        updateStatus(
          project: unknown,
          issue: unknown,
          statusId: string,
        ): Promise<unknown>;
        clearProjectField(
          project: unknown,
          fieldId: string,
          issue: unknown,
        ): Promise<unknown>;
      };
      issueCommentRepository: {
        getCommentsFromIssue(issue: { url: string }): Promise<unknown[]>;
      };
      // True when the issue was already moved to Awaiting Workspace immediately
      // for this message, so the reservation for that message must not move it again.
      isWokenForMessage?: (
        issueUrl: string,
        messageId: string,
      ) => Promise<boolean>;
    },
  ) {}

  private isWokenForEntry = async (
    entry: InboundWakePending,
  ): Promise<boolean> => {
    const messageId = entry.messageSource?.messageId;
    if (
      this.dependencies.isWokenForMessage === undefined ||
      messageId === undefined
    )
      return false;
    return this.dependencies.isWokenForMessage(entry.issueUrl, messageId);
  };
  async execute(input: {
    projectUrl: string;
    nowIso: string;
    dryRun: boolean;
  }): Promise<WakeInboundRecordedIssuesResult> {
    const pending = (
      await this.dependencies.wakeStateRepository.readPending()
    ).filter((entry) => entry.issueUrl !== null);
    const split = splitWakePendingDue(pending, input.nowIso);
    if (!split.due.length) return { woken: [], skipped: [], failed: [] };
    const projectId =
      await this.dependencies.projectRepository.findProjectIdByUrl(
        input.projectUrl,
      );
    if (projectId === null)
      throw new Error(`project not found: ${input.projectUrl}`);
    const project =
      await this.dependencies.projectRepository.getProject(projectId);
    if (project === null)
      throw new Error(`project not found: ${input.projectUrl}`);
    const statusOption = project.status.statuses.find(
      (status) => status.name === AWAITING_WORKSPACE_STATUS_NAME,
    );
    if (!statusOption)
      throw new Error(
        `project has no ${AWAITING_WORKSPACE_STATUS_NAME} status option`,
      );
    const issueMap = new Map(
      (
        await this.dependencies.issueRepository.getAllIssues(projectId)
      ).issues.map((issue) => [issue.url, issue]),
    );
    const result: WakeInboundRecordedIssuesResult = {
      woken: [],
      skipped: [],
      failed: [],
    };
    const failedUrls = new Set<string>();
    const preparationUrls = new Set<string>();
    const commentLookupFailedUrls = new Set<string>();
    const seen = new Set<string>();
    for (const entry of split.due) {
      if (seen.has(entry.issueUrl)) continue;
      seen.add(entry.issueUrl);
      const issue = issueMap.get(entry.issueUrl) ?? null;
      const decision = wakeDecisionOf(
        issue === null
          ? null
          : {
              url: issue.url,
              status: issue.status,
              isClosed: issue.isClosed,
              isPr: issue.isPr,
            },
      );
      if (decision.kind !== 'wake') {
        result.skipped.push({
          issueUrl: entry.issueUrl,
          reason: decision.reason,
        });
        if (decision.kind === 'preparation')
          preparationUrls.add(entry.issueUrl);
        continue;
      }
      try {
        const dueEntries = split.due.filter(
          (dueEntry) => dueEntry.issueUrl === entry.issueUrl,
        );
        let comments: unknown[] = [];
        if (dueEntries.some(hasSentAt)) {
          try {
            comments =
              await this.dependencies.issueCommentRepository.getCommentsFromIssue(
                { url: entry.issueUrl },
              );
          } catch (error) {
            commentLookupFailedUrls.add(entry.issueUrl);
            result.failed.push({
              issueUrl: entry.issueUrl,
              reason: reasonOf(error),
            });
            continue;
          }
        }
        const alreadyWokenEntries = new Set<InboundWakePending>();
        for (const dueEntry of dueEntries)
          if (await this.isWokenForEntry(dueEntry))
            alreadyWokenEntries.add(dueEntry);
        const canDrop = dueEntries.every((dueEntry) => {
          if (alreadyWokenEntries.has(dueEntry)) return true;
          const recordTime = recordCommentTimeOf(
            comments,
            dueEntry.messageSource,
          );
          const quotedSentAtForms = quotedSentAtFormsOf(dueEntry.messageSource);
          return (
            recordTime !== null &&
            comments.some((comment) =>
              isAgentReportAfter(
                comment,
                recordTime.toISOString(),
                quotedSentAtForms,
              ),
            )
          );
        });
        if (canDrop) {
          result.skipped.push({
            issueUrl: entry.issueUrl,
            reason:
              alreadyWokenEntries.size > 0
                ? 'alreadyWokenForMessage'
                : 'agentReportAfterRecord',
          });
          continue;
        }
        if (!input.dryRun) {
          await this.dependencies.issueRepository.updateStatus(
            project,
            issue,
            statusOption.id,
          );
          if (issue?.nextActionHour !== null && project.nextActionHour !== null)
            await this.dependencies.issueRepository.clearProjectField(
              project,
              project.nextActionHour.fieldId,
              issue,
            );
          if (issue?.nextActionDate !== null && project.nextActionDate !== null)
            await this.dependencies.issueRepository.clearProjectField(
              project,
              project.nextActionDate.fieldId,
              issue,
            );
        }
        result.woken.push({
          issueUrl: entry.issueUrl,
          previousStatus: issue?.status ?? null,
          reason: entry.reason ?? null,
          messageSource: entry.messageSource ?? null,
          recordedAtIso: entry.recordedAtIso,
        });
      } catch (error) {
        failedUrls.add(entry.issueUrl);
        result.failed.push({
          issueUrl: entry.issueUrl,
          reason: reasonOf(error),
        });
      }
    }
    if (!input.dryRun) {
      const remove = split.due.filter(
        (entry) =>
          !failedUrls.has(entry.issueUrl) &&
          !preparationUrls.has(entry.issueUrl) &&
          !commentLookupFailedUrls.has(entry.issueUrl),
      );
      const replace: InboundWakePending[] = [];
      for (const entry of split.due) {
        if (preparationUrls.has(entry.issueUrl))
          replace.push({ ...entry, heldInPreparation: true });
      }
      if (remove.length || replace.length)
        await this.dependencies.wakeStateRepository.updatePending({
          remove,
          replace,
        });
    }
    return result;
  }
}
