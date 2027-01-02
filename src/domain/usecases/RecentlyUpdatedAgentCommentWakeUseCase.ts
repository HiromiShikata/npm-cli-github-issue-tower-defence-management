import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import { IssueCommentRepository } from './adapter-interfaces/IssueCommentRepository';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { IssueAgentCommentWakeUseCase } from './IssueAgentCommentWakeUseCase';
import { agentCommentWakeTargetStatusNamesOf } from './IssueAgentCommentWakeUseCase';
import { AgentCommentWakeLogRepository } from './adapter-interfaces/AgentCommentWakeLogRepository';

export type RecentComment = { issueUrl: string; updatedAt: Date };

export type WaitingBoard = { project: Project; issues: Issue[] };

const LOOKBACK_MILLISECONDS = 5 * 60 * 1000;
const OVERLAP_MILLISECONDS = 60 * 1000;
const RATE_LIMIT_WITHOUT_RESET_WAIT_MILLISECONDS = 60 * 1000;

export type ReadFailureClassification =
  { kind: 'rateLimited'; resetAtMs: number | null } | { kind: 'other' };

export const waitingRepositoriesOf = (board: WaitingBoard): string[] => {
  const targetStatuses = agentCommentWakeTargetStatusNamesOf(board.project);
  return [
    ...new Set(
      board.issues
        .filter(
          (issue) =>
            !issue.isClosed &&
            !issue.isPr &&
            targetStatuses.includes(issue.status ?? ''),
        )
        .map((issue) => issue.nameWithOwner),
    ),
  ];
};

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export class RecentlyUpdatedAgentCommentWakeUseCase {
  private readonly watermarkMsByRepository = new Map<string, number>();
  private readonly retryNotBeforeMsByPendingIssueUrl = new Map<
    string,
    number
  >();
  private hasReadBoard = false;

  constructor(
    readonly dependencies: {
      readBoard: () => Promise<WaitingBoard | null>;
      listRecentComments: (
        repository: string,
        sinceMs: number,
      ) => Promise<RecentComment[] | null>;
      allowedIssueAuthors: string[] | null;
      issueRepository: Pick<
        IssueRepository,
        | 'get'
        | 'getIssueByUrl'
        | 'updateStatus'
        | 'clearProjectField'
        | 'removeIssueFromProjectCache'
      >;
      issueCommentRepository: Pick<
        IssueCommentRepository,
        'getCommentsFromIssue' | 'createComment'
      >;
      logError: (message: string) => void;
      nowMs: () => number;
      classifyReadFailure: (error: unknown) => ReadFailureClassification;
      wakeLog?: AgentCommentWakeLogRepository;
    },
  ) {}

  private retryNotBeforeMsOf = (error: unknown, startedMs: number): number => {
    const classification = this.dependencies.classifyReadFailure(error);
    if (classification.kind === 'rateLimited') {
      return (
        classification.resetAtMs ??
        startedMs + RATE_LIMIT_WITHOUT_RESET_WAIT_MILLISECONDS
      );
    }
    return startedMs;
  };

  run = async (): Promise<void> => {
    const {
      readBoard,
      listRecentComments,
      issueRepository,
      issueCommentRepository,
      logError,
      nowMs,
    } = this.dependencies;
    const board = await readBoard();
    if (board === null) return;
    const startedMs = nowMs();
    const issueUrls = new Set<string>();
    const attributedFailureUrls = new Set<string>();
    if (!this.hasReadBoard) {
      for (const issue of board.issues) {
        if (
          !issue.isClosed &&
          !issue.isPr &&
          issue.dependedIssueUrls.length === 0 &&
          agentCommentWakeTargetStatusNamesOf(board.project).includes(
            issue.status ?? '',
          )
        ) {
          issueUrls.add(issue.url);
        }
      }
      this.hasReadBoard = true;
    }
    for (const [url, notBeforeMs] of this.retryNotBeforeMsByPendingIssueUrl) {
      if (notBeforeMs <= startedMs) issueUrls.add(url);
    }
    for (const repository of waitingRepositoriesOf(board)) {
      const sinceMs =
        (this.watermarkMsByRepository.get(repository) ??
          startedMs - LOOKBACK_MILLISECONDS) - OVERLAP_MILLISECONDS;
      let comments: RecentComment[] | null;
      try {
        comments = await listRecentComments(repository, sinceMs);
      } catch (error) {
        logError(
          `listing agent comment wake candidates of ${repository} failed: ${messageOf(error)}`,
        );
        continue;
      }
      this.watermarkMsByRepository.set(repository, startedMs);
      for (const comment of comments ?? []) {
        if (comment.updatedAt.getTime() < sinceMs) continue;
        const notBeforeMs = this.retryNotBeforeMsByPendingIssueUrl.get(
          comment.issueUrl,
        );
        if (notBeforeMs !== undefined && notBeforeMs > startedMs) continue;
        issueUrls.add(comment.issueUrl);
      }
    }
    for (const url of issueUrls) {
      this.retryNotBeforeMsByPendingIssueUrl.delete(url);
    }
    for (const url of this.retryNotBeforeMsByPendingIssueUrl.keys()) {
      issueUrls.delete(url);
    }
    try {
      const issues: Issue[] = [];
      for (const url of issueUrls) {
        let issue: Issue | null;
        try {
          issue = await issueRepository.getIssueByUrl(url, {
            bypassCache: true,
          });
        } catch (error) {
          logError(
            `reading ${url} for an agent comment wake failed: ${messageOf(error)}`,
          );
          this.retryNotBeforeMsByPendingIssueUrl.set(
            url,
            this.retryNotBeforeMsOf(error, startedMs),
          );
          continue;
        }
        if (issue !== null) issues.push(issue);
      }
      if (issues.length === 0) return;
      await new IssueAgentCommentWakeUseCase({
        issueRepository,
        issueCommentRepository,
        wakeLog: this.dependencies.wakeLog,
        nowMs: this.dependencies.nowMs,
        onRateLimited: ({ issueUrl, retryAtMs }) => {
          this.retryNotBeforeMsByPendingIssueUrl.set(issueUrl, retryAtMs);
        },
        onCandidateFailed: (failure) => {
          attributedFailureUrls.add(failure.issueUrl);
          this.retryNotBeforeMsByPendingIssueUrl.set(
            failure.issueUrl,
            this.retryNotBeforeMsOf(failure.error, startedMs),
          );
        },
      }).run({
        project: board.project,
        issues,
        allowedIssueAuthors: this.dependencies.allowedIssueAuthors,
      });
    } catch (error) {
      if (attributedFailureUrls.size === 0) {
        for (const url of issueUrls) {
          this.retryNotBeforeMsByPendingIssueUrl.set(url, startedMs);
        }
      }
      throw error;
    }
  };
}
