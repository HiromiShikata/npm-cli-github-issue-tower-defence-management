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
  private readonly pendingIssueUrls = new Set<string>();

  constructor(
    readonly dependencies: {
      readBoard: () => Promise<WaitingBoard | null>;
      listRecentComments: (
        repository: string,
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
      wakeLog?: AgentCommentWakeLogRepository;
    },
  ) {}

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
    const issueUrls = new Set<string>(this.pendingIssueUrls);
    this.pendingIssueUrls.clear();
    for (const repository of waitingRepositoriesOf(board)) {
      const sinceMs =
        (this.watermarkMsByRepository.get(repository) ??
          startedMs - LOOKBACK_MILLISECONDS) - OVERLAP_MILLISECONDS;
      let comments: RecentComment[] | null;
      try {
        comments = await listRecentComments(repository);
      } catch (error) {
        logError(
          `listing agent comment wake candidates of ${repository} failed: ${messageOf(error)}`,
        );
        continue;
      }
      this.watermarkMsByRepository.set(repository, startedMs);
      for (const comment of comments ?? []) {
        if (comment.updatedAt.getTime() >= sinceMs)
          issueUrls.add(comment.issueUrl);
      }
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
          this.pendingIssueUrls.add(url);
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
      }).run({
        project: board.project,
        issues,
        allowedIssueAuthors: this.dependencies.allowedIssueAuthors,
      });
    } catch (error) {
      for (const url of issueUrls) this.pendingIssueUrls.add(url);
      throw error;
    }
  };
}
