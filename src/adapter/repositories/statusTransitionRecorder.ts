import path from 'node:path';
import type { IssueStatusTransitionRepository } from '../../domain/usecases/adapter-interfaces/IssueStatusTransitionRepository';
import type { IssueStatusSnapshot } from '../../domain/usecases/issueStatusSnapshotOf';
import {
  RecordIssueStatusTransitionsUseCase,
  type RecordIssueStatusTransitionsResult,
} from '../../domain/usecases/RecordIssueStatusTransitionsUseCase';
import {
  GithubIssueStatusTransitionRepository,
  parseGithubIssueUrl,
} from './GithubIssueStatusTransitionRepository';
import { postGithubGraphqlJson } from './githubGraphqlClient';
import { NodeFileStatusSyncStateRepository } from './NodeFileStatusSyncStateRepository';
import { NodeFileStatusTransitionLog } from './NodeFileStatusTransitionLog';
import {
  fetchGithubRateLimitJson,
  readGithubRateLimitQuota,
} from './githubRateLimitQuota';
import { projectCacheDirectory } from './localStorageCacheDirectory';

export const statusTransitionLogFilePathOf = (projectName: string): string =>
  path.join(projectCacheDirectory(projectName), 'status-transitions.jsonl');

export const statusTransitionSyncStateFilePathOf = (
  projectName: string,
): string =>
  path.join(
    projectCacheDirectory(projectName),
    'status-transition-sync-state.json',
  );

export type StatusTransitionRecorderInput = {
  candidateIssueUrls: string[];
  issues: IssueStatusSnapshot[];
  projectId: string;
  graphqlRateLimitFloor?: number;
};

export type StatusTransitionRecorder = {
  recordChangedIssueUrls: (
    input: StatusTransitionRecorderInput,
  ) => Promise<RecordIssueStatusTransitionsResult>;
};

export const fetchGraphqlData = async (
  ghToken: string,
  query: string,
): Promise<unknown> => {
  const body = await postGithubGraphqlJson<{
    data?: unknown;
    errors?: unknown[];
  }>({ ghToken, query });
  if (Array.isArray(body.errors) && body.errors.length > 0) {
    throw new Error(
      `GitHub GraphQL returned errors: ${JSON.stringify(body.errors)}`,
    );
  }
  if (body.data === undefined) {
    throw new Error('GitHub GraphQL response has no data');
  }
  return body.data;
};

export const createStatusTransitionRecorder = (input: {
  projectName: string;
  ghToken: string;
  loadGraphqlRateLimitFloor: () => number;
}): StatusTransitionRecorder => {
  const repositoryByOwnerAndRepo = new Map<
    string,
    IssueStatusTransitionRepository
  >();
  const repositoryOfIssueUrl = (
    issueUrl: string,
  ): IssueStatusTransitionRepository => {
    const { owner, repo } = parseGithubIssueUrl(issueUrl);
    const key = `${owner}/${repo}`;
    const existing = repositoryByOwnerAndRepo.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const created = new GithubIssueStatusTransitionRepository({
      owner,
      repo,
      fetchGraphql: (query) => fetchGraphqlData(input.ghToken, query),
    });
    repositoryByOwnerAndRepo.set(key, created);
    return created;
  };
  const useCase = new RecordIssueStatusTransitionsUseCase({
    transitionRepository: {
      fetchStatusTransitionsOfIssue: (issueUrl, projectId) =>
        repositoryOfIssueUrl(issueUrl).fetchStatusTransitionsOfIssue(
          issueUrl,
          projectId,
        ),
    },
    transitionLog: new NodeFileStatusTransitionLog(
      statusTransitionLogFilePathOf(input.projectName),
    ),
    rateLimitRepository: {
      getRemainingRequestCount: async () =>
        (
          await readGithubRateLimitQuota(
            input.ghToken,
            fetchGithubRateLimitJson,
          )
        )?.graphql ?? null,
    },
    syncStateRepository: new NodeFileStatusSyncStateRepository(
      statusTransitionSyncStateFilePathOf(input.projectName),
    ),
  });
  return {
    recordChangedIssueUrls: (recordInput) =>
      useCase.run({
        candidateIssueUrls: recordInput.candidateIssueUrls,
        issues: recordInput.issues,
        graphqlRateLimitFloor:
          recordInput.graphqlRateLimitFloor ??
          input.loadGraphqlRateLimitFloor(),
        projectId: recordInput.projectId,
      }),
  };
};
