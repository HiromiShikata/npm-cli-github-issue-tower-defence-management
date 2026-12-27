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
): Record<string, IssueStatusEntry> => {
  const merged: Record<string, IssueStatusEntry> = {
    ...storedStatusByIssueUrl,
  };
  for (const issue of issues) {
    merged[issue.issueUrl] = {
      status: issue.status,
      statusEnteredAt: issue.statusEnteredAt,
    };
  }
  return merged;
};

const fetchOrLogFailure = async (
  transitionRepository: IssueStatusTransitionRepository,
  issueUrl: string,
  projectId: string,
): Promise<FetchedIssueStatusTransitions | null> => {
  try {
    return await transitionRepository.fetchStatusTransitionsOfIssue(
      issueUrl,
      projectId,
    );
  } catch (error) {
    console.error(
      `[RecordIssueStatusTransitions] Failed to fetch status transitions of ${issueUrl}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
};

export class RecordIssueStatusTransitionsUseCase {
  constructor(
    readonly dependencies: {
      transitionRepository: IssueStatusTransitionRepository;
      transitionLog: StatusTransitionLog;
      syncStateRepository: StatusTransitionSyncStateRepository;
    },
  ) {}

  run = async (input: {
    candidateIssueUrls: string[];
    issues: IssueStatusSnapshot[];
    graphqlRateLimitFloor: number;
    projectId: string;
  }): Promise<RecordIssueStatusTransitionsResult> => {
    const { transitionRepository, transitionLog, syncStateRepository } =
      this.dependencies;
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
    let lastRemainingGraphqlRequestCount: number | null = null;
    try {
      for (const issueUrl of candidateIssueUrls) {
        if (
          lastRemainingGraphqlRequestCount !== null &&
          lastRemainingGraphqlRequestCount < input.graphqlRateLimitFloor
        ) {
          stoppedForRateLimit = true;
          break;
        }
        const fetched = await fetchOrLogFailure(
          transitionRepository,
          issueUrl,
          input.projectId,
        );
        if (fetched === null) {
          continue;
        }
        lastRemainingGraphqlRequestCount = fetched.remainingGraphqlRequestCount;
        const newRecords = selectNewStatusTransitions({
          existing: storedRecords,
          fetched: fetched.transitions,
        });
        await transitionLog.append(newRecords);
        storedRecords.push(...newRecords);
        appendedCount += newRecords.length;
        succeededIssueUrls.add(issueUrl);
      }
    } finally {
      await syncStateRepository.write({
        pendingIssueUrls: pendingIssueUrls(),
        statusByIssueUrl: statusByIssueUrlAfterRun(
          persistedState.statusByIssueUrl,
          input.issues,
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
