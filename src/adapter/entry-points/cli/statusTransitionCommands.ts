import type { Issue } from '../../../domain/entities/Issue';
import { aggregateStatusTransitionsByDay } from '../../../domain/usecases/aggregateStatusTransitionsByDay';
import { renderDailyStatusTransitionSummaryCsv } from '../../../domain/usecases/renderDailyStatusTransitionSummaryCsv';
import { issueStatusSnapshotOf } from '../../../domain/usecases/issueStatusSnapshotOf';
import { selectBackfillIssueUrls } from '../../../domain/usecases/selectBackfillIssueUrls';
import type { BackfillCandidateIssue } from '../../../domain/usecases/selectBackfillIssueUrls';
import type { StatusTransitionRecorder } from '../../repositories/statusTransitionRecorder';
import { NodeFileStatusTransitionLog } from '../../repositories/NodeFileStatusTransitionLog';
import { fetchOwnerIssueSummariesUpdatedSince } from '../../repositories/GithubRepositoryIssueSearch';
import { parseGithubIssueUrl } from '../../repositories/GithubIssueStatusTransitionRepository';

const SINCE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const ownersOf = (input: {
  issueUrls: string[];
  storedIssueUrls: string[];
}): string[] => {
  const owners = new Set<string>();
  for (const issueUrl of [...input.issueUrls, ...input.storedIssueUrls]) {
    owners.add(parseGithubIssueUrl(issueUrl).owner);
  }
  return [...owners];
};

export const searchIssueSummariesOfOwners = async (input: {
  owners: string[];
  projectId: string;
  since: string;
  until: string;
  graphqlRateLimitFloor: number;
  initialRemainingGraphqlRequestCount: number | null;
  fetchGraphql: (query: string) => Promise<unknown>;
  onOwnerSearched?: (input: {
    owner: string;
    issueCount: number;
    graphqlCallCount: number;
  }) => void;
}): Promise<{
  issues: BackfillCandidateIssue[];
  graphqlCallCount: number;
  stoppedForRateLimit: boolean;
  unsearchedOwners: string[];
  truncatedWindowsByOwner: Record<string, string[]>;
  searchedIssueCountByOwner: Record<string, number>;
}> => {
  const issues: BackfillCandidateIssue[] = [];
  const searchedIssueCountByOwner: Record<string, number> = {};
  let graphqlCallCount = 0;
  let remainingGraphqlRequestCount = input.initialRemainingGraphqlRequestCount;
  let stoppedForRateLimit = false;
  const unsearchedOwners: string[] = [];
  const truncatedWindowsByOwner: Record<string, string[]> = {};

  for (const [index, owner] of input.owners.entries()) {
    if (
      stoppedForRateLimit ||
      (remainingGraphqlRequestCount !== null &&
        remainingGraphqlRequestCount < input.graphqlRateLimitFloor)
    ) {
      stoppedForRateLimit = true;
      unsearchedOwners.push(...input.owners.slice(index));
      break;
    }
    const searchResult = await fetchOwnerIssueSummariesUpdatedSince({
      owner,
      projectId: input.projectId,
      since: input.since,
      until: input.until,
      graphqlRateLimitFloor: input.graphqlRateLimitFloor,
      initialRemainingGraphqlRequestCount: remainingGraphqlRequestCount,
      fetchGraphql: input.fetchGraphql,
    });
    issues.push(...searchResult.issues);
    graphqlCallCount += searchResult.graphqlCallCount;
    searchedIssueCountByOwner[owner] = searchResult.issues.length;
    if (searchResult.truncatedWindows.length > 0) {
      truncatedWindowsByOwner[owner] = searchResult.truncatedWindows;
    }
    remainingGraphqlRequestCount = searchResult.remainingGraphqlRequestCount;
    input.onOwnerSearched?.({
      owner,
      issueCount: searchResult.issues.length,
      graphqlCallCount: searchResult.graphqlCallCount,
    });
    if (searchResult.stoppedForRateLimit) {
      stoppedForRateLimit = true;
      unsearchedOwners.push(...input.owners.slice(index + 1));
      break;
    }
  }
  return {
    issues,
    graphqlCallCount,
    stoppedForRateLimit,
    unsearchedOwners,
    truncatedWindowsByOwner,
    searchedIssueCountByOwner,
  };
};

export const parseBackfillSince = (value: string): string => {
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  if (
    !SINCE_PATTERN.test(value) ||
    Number.isNaN(timestamp) ||
    new Date(timestamp).toISOString().slice(0, 10) !== value
  ) {
    throw new Error(
      `--since must be a real calendar date in YYYY-MM-DD form, got: ${value}`,
    );
  }
  return value;
};

export const renderStatusTransitionCsvOfFile = async (
  filePath: string,
): Promise<string> => {
  const records = await new NodeFileStatusTransitionLog(filePath).readAll();
  return renderDailyStatusTransitionSummaryCsv(
    aggregateStatusTransitionsByDay(records),
  );
};

export const backfillStatusTransitionsOfIssues = async (input: {
  issues: Issue[];
  since: string;
  recorder: StatusTransitionRecorder;
  projectId: string;
  searchedIssues?: BackfillCandidateIssue[];
}) => {
  const cachedIssues: BackfillCandidateIssue[] = input.issues
    .filter((issue) => issue.isPr !== true)
    .map((issue) => ({
      url: issue.url,
      createdAt: issue.createdAt.toISOString(),
      updatedAt: issue.updatedAt ? issue.updatedAt.toISOString() : null,
    }));
  const candidateIssuesByUrl = new Map<string, BackfillCandidateIssue>();
  for (const issue of [...cachedIssues, ...(input.searchedIssues ?? [])]) {
    if (!candidateIssuesByUrl.has(issue.url)) {
      candidateIssuesByUrl.set(issue.url, issue);
    }
  }
  const candidateIssues = [...candidateIssuesByUrl.values()];
  const selectedIssueUrls = selectBackfillIssueUrls({
    issues: candidateIssues,
    since: input.since,
  });
  const result = await input.recorder.recordChangedIssueUrls({
    candidateIssueUrls: selectedIssueUrls,
    issues: input.issues.map(issueStatusSnapshotOf),
    projectId: input.projectId,
  });
  return { selectedIssueUrls, result };
};
