import {
  RecentlyUpdatedAgentCommentWakeUseCase,
  RecentComment,
  WaitingBoard,
} from '../../../domain/usecases/RecentlyUpdatedAgentCommentWakeUseCase';
import { AgentCommentWakeLogRepository } from '../../../domain/usecases/adapter-interfaces/AgentCommentWakeLogRepository';
import { IssueCommentRepository } from '../../../domain/usecases/adapter-interfaces/IssueCommentRepository';
import { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import {
  AGENT_COMMENT_WAKE_INTERVAL_MILLISECONDS,
  startAgentCommentWakeLoop,
} from './agentCommentWakeLoop';
import {
  githubRateLimitResetAt,
  isGitHubRateLimitError,
} from '../../repositories/issue/githubRateLimitRetry';

export type ConsoleAgentCommentWakeProject = {
  projectName: string;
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
};

export const startConsoleAgentCommentWake = (params: {
  projects: ConsoleAgentCommentWakeProject[];
  wakeLog: AgentCommentWakeLogRepository;
  logError: (message: string) => void;
  nowMs?: () => number;
  intervalMilliseconds?: number;
}): (() => Promise<void>) => {
  const nowMs = params.nowMs ?? Date.now;
  const stops = params.projects.map(({ projectName, ...project }) => {
    const logError = (message: string): void =>
      params.logError(`[${projectName}] ${message}`);
    const useCase = new RecentlyUpdatedAgentCommentWakeUseCase({
      ...project,
      logError,
      nowMs,
      wakeLog: params.wakeLog,
      classifyReadFailure: (error: unknown) => {
        if (!isGitHubRateLimitError(error)) return { kind: 'other' };
        const resetAt = githubRateLimitResetAt(error, nowMs());
        return {
          kind: 'rateLimited',
          resetAtMs: resetAt === null ? null : Date.parse(resetAt),
        };
      },
    });
    return startAgentCommentWakeLoop({
      run: useCase.run,
      intervalMilliseconds:
        params.intervalMilliseconds ?? AGENT_COMMENT_WAKE_INTERVAL_MILLISECONDS,
      logError,
    });
  });
  return async () => {
    await Promise.all(stops.map((stop) => stop()));
  };
};
