import type { Issue } from '../../../domain/entities/Issue';
import { aggregateStatusTransitionsByDay } from '../../../domain/usecases/aggregateStatusTransitionsByDay';
import { renderDailyStatusTransitionSummaryCsv } from '../../../domain/usecases/renderDailyStatusTransitionSummaryCsv';
import { issueStatusSnapshotOf } from '../../../domain/usecases/issueStatusSnapshotOf';
import { selectBackfillIssueUrls } from '../../../domain/usecases/selectBackfillIssueUrls';
import type { BackfillCandidateIssue } from '../../../domain/usecases/selectBackfillIssueUrls';
import type { StatusTransitionRecorder } from '../../repositories/statusTransitionRecorder';
import { NodeFileStatusTransitionLog } from '../../repositories/NodeFileStatusTransitionLog';
import { fetchRepositoryIssueSummariesUpdatedSince } from '../../repositories/GithubRepositoryIssueSearch';
import { parseGithubIssueUrl } from '../../repositories/GithubIssueStatusTransitionRepository';

const SINCE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const repositoryKeysOf = (input: {
  issueUrls: string[];
  storedIssueUrls: string[];
}): string[] => {
  const keys = new Set<string>();
  for (const issueUrl of [...input.issueUrls, ...input.storedIssueUrls]) {
    const { owner, repo } = parseGithubIssueUrl(issueUrl);
    keys.add(`${owner}/${repo}`);
  }
  return [...keys];
};

export const searchIssueSummariesOfRepositories = async (input: {
  repositoryKeys: string[];
  since: string;
  graphqlRateLimitFloor: number;
  initialRemainingGraphqlRequestCount: number | null;
  fetchGraphql: (query: string) => Promise<unknown>;
  onRepositorySearched?: (input: {
    repositoryKey: string;
    issueCount: number;
    graphqlCallCount: number;
  }) => void;
}): Promise<{
  issues: BackfillCandidateIssue[];
  graphqlCallCount: number;
  stoppedForRateLimit: boolean;
  unsearchedRepositoryKeys: string[];
  searchedIssueCountByRepositoryKey: Record<string, number>;
}> => {
  const issues: BackfillCandidateIssue[] = [];
  const searchedIssueCountByRepositoryKey: Record<string, number> = {};
  let graphqlCallCount = 0;
  let remainingGraphqlRequestCount = input.initialRemainingGraphqlRequestCount;
  let stoppedForRateLimit = false;
  const unsearchedRepositoryKeys: string[] = [];

  for (const [index, repositoryKey] of input.repositoryKeys.entries()) {
    if (
      stoppedForRateLimit ||
      (remainingGraphqlRequestCount !== null &&
        remainingGraphqlRequestCount < input.graphqlRateLimitFloor)
    ) {
      stoppedForRateLimit = true;
      unsearchedRepositoryKeys.push(...input.repositoryKeys.slice(index));
      break;
    }
    const slashIndex = repositoryKey.indexOf('/');
    const owner = repositoryKey.slice(0, slashIndex);
    const repo = repositoryKey.slice(slashIndex + 1);
    const searchResult = await fetchRepositoryIssueSummariesUpdatedSince({
      owner,
      repo,
      since: input.since,
      graphqlRateLimitFloor: input.graphqlRateLimitFloor,
      initialRemainingGraphqlRequestCount: remainingGraphqlRequestCount,
      fetchGraphql: input.fetchGraphql,
    });
    issues.push(...searchResult.issues);
    graphqlCallCount += searchResult.graphqlCallCount;
    searchedIssueCountByRepositoryKey[repositoryKey] =
      searchResult.issues.length;
    remainingGraphqlRequestCount = searchResult.remainingGraphqlRequestCount;
    input.onRepositorySearched?.({
      repositoryKey,
      issueCount: searchResult.issues.length,
      graphqlCallCount: searchResult.graphqlCallCount,
    });
    if (searchResult.stoppedForRateLimit) {
      stoppedForRateLimit = true;
      unsearchedRepositoryKeys.push(...input.repositoryKeys.slice(index + 1));
      break;
    }
  }
  return {
    issues,
    graphqlCallCount,
    stoppedForRateLimit,
    unsearchedRepositoryKeys,
    searchedIssueCountByRepositoryKey,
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
