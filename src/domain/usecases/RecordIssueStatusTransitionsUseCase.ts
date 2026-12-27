import type { StatusTransitionRecord } from '../entities/StatusTransition';
import type {
  FetchedIssueStatusTransitions,
  IssueStatusTransitionRepository,
} from './adapter-interfaces/IssueStatusTransitionRepository';
import type { StatusTransitionLog } from './adapter-interfaces/StatusTransitionLog';
import type {
  IssueStatusEntry,
  StatusTransitionSyncStateRepository,
} from './adapter-interfaces/StatusTransitionSyncStateRepository';
import type { GitHubGraphqlRateLimitRepository } from './adapter-interfaces/GitHubGraphqlRateLimitRepository';
import type { IssueStatusSnapshot } from './issueStatusSnapshotOf';
import { selectNewStatusTransitions } from './selectNewStatusTransitions';

export type RecordIssueStatusTransitionsResult = {
  appendedCount: number;
  stoppedForRateLimit: boolean;
  pendingIssueUrls: string[];
};

const uniqueUrlsInOrder = (urls: string[]): string[] => [...new Set(urls)];

const statusByIssueUrlAfterRun = (
  storedStatusByIssueUrl: Record<string, IssueStatusEntry>,
  issues: IssueStatusSnapshot[],
  succeededIssueUrls: Set<string>,
): Record<string, IssueStatusEntry> => {
  const merged: Record<string, IssueStatusEntry> = {
    ...storedStatusByIssueUrl,
  };
  const currentIssueUrls = new Set(issues.map((issue) => issue.issueUrl));
  for (const issueUrl of succeededIssueUrls) {
    if (!currentIssueUrls.has(issueUrl)) {
      delete merged[issueUrl];
    }
  }
  for (const issue of issues) {
    merged[issue.issueUrl] = {
      status: issue.status,
      statusEnteredAt: issue.statusEnteredAt,
    };
  }
  return merged;
};

type FetchOutcome =
  | { status: 'fetched'; fetched: FetchedIssueStatusTransitions }
  | { status: 'failed' }
  | { status: 'rateLimited' };

const errorMessageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const httpStatusOf = (error: unknown): number | null => {
  if (typeof error !== 'object' || error === null || !('response' in error)) {
    return null;
  }
  const { response } = error;
  if (
    typeof response !== 'object' ||
    response === null ||
    !('status' in response) ||
    typeof response.status !== 'number'
  ) {
    return null;
  }
  return response.status;
};

const RATE_LIMIT_HTTP_STATUSES: number[] = [403, 429];

const isRateLimitFailure = (error: unknown): boolean => {
  const status = httpStatusOf(error);
  return (
    errorMessageOf(error).toLowerCase().includes('rate limit') ||
    (status !== null && RATE_LIMIT_HTTP_STATUSES.includes(status))
  );
};

const fetchOrLogFailure = async (
  transitionRepository: IssueStatusTransitionRepository,
  issueUrl: string,
  projectId: string,
): Promise<FetchOutcome> => {
  try {
    const fetched = await transitionRepository.fetchStatusTransitionsOfIssue(
      issueUrl,
      projectId,
    );
    return { status: 'fetched', fetched };
  } catch (error) {
    console.error(
      `[RecordIssueStatusTransitions] Failed to fetch status transitions of ${issueUrl}: ${errorMessageOf(error)}`,
    );
    return isRateLimitFailure(error)
      ? { status: 'rateLimited' }
      : { status: 'failed' };
  }
};

export class RecordIssueStatusTransitionsUseCase {
  constructor(
    readonly dependencies: {
      transitionRepository: IssueStatusTransitionRepository;
      transitionLog: StatusTransitionLog;
      syncStateRepository: StatusTransitionSyncStateRepository;
      rateLimitRepository: GitHubGraphqlRateLimitRepository;
    },
  ) {}

  run = async (input: {
    candidateIssueUrls: string[];
    issues: IssueStatusSnapshot[];
    graphqlRateLimitFloor: number;
    projectId: string;
  }): Promise<RecordIssueStatusTransitionsResult> => {
    const {
      transitionRepository,
      transitionLog,
      syncStateRepository,
      rateLimitRepository,
    } = this.dependencies;
    const persistedState = await syncStateRepository.read();
    const candidateIssueUrls = uniqueUrlsInOrder([
      ...input.candidateIssueUrls,
      ...persistedState.pendingIssueUrls,
    ]);
    const storedRecords: StatusTransitionRecord[] =
      await transitionLog.readAll();
    const succeededIssueUrls = new Set<string>();
    const pendingIssueUrls = (): string[] =>
      candidateIssueUrls.filter(
        (issueUrl) => !succeededIssueUrls.has(issueUrl),
      );
    let appendedCount = 0;
    let stoppedForRateLimit = false;
    const remainingGraphqlRequestCount =
      await rateLimitRepository.getRemainingRequestCount();
    try {
      if (
        remainingGraphqlRequestCount !== null &&
        remainingGraphqlRequestCount < input.graphqlRateLimitFloor
      ) {
        stoppedForRateLimit = true;
        return {
          appendedCount,
          stoppedForRateLimit,
          pendingIssueUrls: pendingIssueUrls(),
        };
      }
      for (const [index, issueUrl] of candidateIssueUrls.entries()) {
        const outcome = await fetchOrLogFailure(
          transitionRepository,
          issueUrl,
          input.projectId,
        );
        if (outcome.status === 'rateLimited') {
          stoppedForRateLimit = true;
          break;
        }
        if (outcome.status === 'failed') {
          continue;
        }
        const { fetched } = outcome;
        if (
          index < candidateIssueUrls.length - 1 &&
          fetched.remainingGraphqlRequestCount < input.graphqlRateLimitFloor
        ) {
          stoppedForRateLimit = true;
        }
        const newRecords = selectNewStatusTransitions({
          existing: storedRecords,
          fetched: fetched.transitions,
        });
        await transitionLog.append(newRecords);
        storedRecords.push(...newRecords);
        appendedCount += newRecords.length;
        succeededIssueUrls.add(issueUrl);
        if (stoppedForRateLimit) {
          break;
        }
      }
    } finally {
      await syncStateRepository.write({
        pendingIssueUrls: pendingIssueUrls(),
        statusByIssueUrl: statusByIssueUrlAfterRun(
          persistedState.statusByIssueUrl,
          input.issues,
          succeededIssueUrls,
        ),
      });
    }
    return {
      appendedCount,
      stoppedForRateLimit,
      pendingIssueUrls: pendingIssueUrls(),
    };
  };
}
