import type { StatusTransitionRecord } from '../entities/StatusTransition';
import type {
  FetchedIssueStatusTransitions,
  IssueStatusTransitionRepository,
} from './adapter-interfaces/IssueStatusTransitionRepository';
import type { StatusTransitionLog } from './adapter-interfaces/StatusTransitionLog';
import type { StatusTransitionSyncStateRepository } from './adapter-interfaces/StatusTransitionSyncStateRepository';
import { selectNewStatusTransitions } from './selectNewStatusTransitions';

export type RecordIssueStatusTransitionsResult = {
  appendedCount: number;
  stoppedForRateLimit: boolean;
  pendingIssueUrls: string[];
};

const uniqueUrlsInOrder = (urls: string[]): string[] => [...new Set(urls)];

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
    changedIssueUrls: string[];
    graphqlRateLimitFloor: number;
    projectId: string;
  }): Promise<RecordIssueStatusTransitionsResult> => {
    const { transitionRepository, transitionLog, syncStateRepository } =
      this.dependencies;
    const persistedState = await syncStateRepository.read();
    const candidateIssueUrls = uniqueUrlsInOrder([
      ...input.changedIssueUrls,
      ...persistedState.pendingIssueUrls,
    ]);
    const storedRecords: StatusTransitionRecord[] =
      await transitionLog.readAll();
    const succeededIssueUrls = new Set<string>();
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
        pendingIssueUrls: candidateIssueUrls.filter(
          (issueUrl) => !succeededIssueUrls.has(issueUrl),
        ),
      });
    }
    return {
      appendedCount,
      stoppedForRateLimit,
      pendingIssueUrls: candidateIssueUrls.filter(
        (issueUrl) => !succeededIssueUrls.has(issueUrl),
      ),
    };
  };
}
