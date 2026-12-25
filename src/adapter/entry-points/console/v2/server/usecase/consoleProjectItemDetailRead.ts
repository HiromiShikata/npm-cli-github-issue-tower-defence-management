import type {
  IssueCrossReferenceSource,
  IssueRepository,
  PullRequestFile,
  RelatedPullRequest,
} from '../../../../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ConsoleProjectItemDetail } from '../domain/consoleProjectItemDetail';
import type {
  ConsoleProjectItemLocator,
  ConsoleProjectItemLocation,
} from './adapter-interface/consoleProjectItemLocator';

export type ConsoleProjectItemContentRepository = Pick<
  IssueRepository,
  | 'getIssueOrPullRequestBody'
  | 'getIssueOrPullRequestComments'
  | 'getIssueOrPullRequestCrossReferences'
  | 'getIssueOrPullRequestState'
  | 'getPullRequestDetail'
  | 'getPullRequestCommits'
  | 'getPullRequestSummary'
  | 'findRelatedOpenPRs'
  | 'getOpenPullRequestCiStatus'
>;

export type ConsoleProjectItemDetailReadResult =
  | { kind: 'found'; detail: ConsoleProjectItemDetail }
  | { kind: 'unknownProject' }
  | { kind: 'unknownItem' };

const stateOf = (
  state: string,
  merged: boolean,
): 'open' | 'closed' | 'merged' =>
  merged ? 'merged' : state.toLowerCase() === 'open' ? 'open' : 'closed';

const stateReasonOf = (
  stateReason: string,
): 'completed' | 'not_planned' | null => {
  const normalized = stateReason.toLowerCase();
  return normalized === 'completed' || normalized === 'not_planned'
    ? normalized
    : null;
};

const mergeableStatusOf = (
  mergeable: string | null,
): 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN' =>
  mergeable === 'MERGEABLE' || mergeable === 'CONFLICTING'
    ? mergeable
    : 'UNKNOWN';

const mergeStatusOf = (input: {
  isConflicted: boolean;
  mergeable: string | null;
  isPassedAllCiJob: boolean;
  isCiStateSuccess: boolean;
  isBranchOutOfDate: boolean;
  missingRequiredCheckNames: string[];
}) => ({
  isConflicted: input.isConflicted,
  mergeableStatus: mergeableStatusOf(input.mergeable),
  isPassedAllCiJob: input.isPassedAllCiJob,
  isCiStateSuccess: input.isCiStateSuccess,
  isBranchOutOfDate: input.isBranchOutOfDate,
  missingRequiredCheckNames: input.missingRequiredCheckNames,
});

const changedFilesOf = (
  files: PullRequestFile[],
): ConsoleProjectItemDetail['pullRequest'] extends infer Content
  ? Content extends { files: infer Result }
    ? Result
    : never
  : never =>
  files.map((file) => ({
    path: file.filename,
    additions: file.additions,
    deletions: file.deletions,
    status: file.status,
    patch: file.patch,
    rawUrl: file.rawUrl,
  }));

const relatedPullRequestOf = async (
  repository: ConsoleProjectItemContentRepository,
  related: RelatedPullRequest,
): Promise<ConsoleProjectItemDetail['relatedPullRequests'][number]> => {
  const detail = await repository.getPullRequestDetail(related.url);
  if (detail === null)
    throw new Error(`Pull request detail unavailable for ${related.url}`);
  return {
    url: related.url,
    branchName: related.branchName,
    createdAt: related.createdAt,
    isDraft: related.isDraft,
    isResolvedAllReviewComments: related.isResolvedAllReviewComments,
    isCiStatusAvailable: related.ciStatusAvailability === 'AVAILABLE',
    mergeStatus: mergeStatusOf(related),
    summary: await repository.getPullRequestSummary(related.url),
    files: changedFilesOf(detail.files),
    commits: await repository.getPullRequestCommits(related.url),
  };
};

const detailOf = async (
  repository: ConsoleProjectItemContentRepository,
  location: ConsoleProjectItemLocation,
  projectItemId: string,
): Promise<ConsoleProjectItemDetail> => {
  const state = await repository.getIssueOrPullRequestState(location.url);
  const [body, comments, crossReferences] = await Promise.all([
    repository.getIssueOrPullRequestBody(location.url),
    repository.getIssueOrPullRequestComments(location.url),
    repository.getIssueOrPullRequestCrossReferences(location.url),
  ]);
  const base = {
    projectItemId,
    url: location.url,
    title: state.title,
    body,
    labels: location.labels,
    state: stateOf(state.state, state.merged),
    stateReason: stateReasonOf(state.stateReason),
    comments: comments.map((comment) => ({
      commentId: String(comment.id),
      author: comment.author,
      body: comment.body,
      createdAt: comment.createdAt,
    })),
    crossReferences: crossReferences.map((reference) => ({
      referencedAt: reference.referencedAt,
      source: {
        ...reference.source,
        kind: reference.source.kind === 'issue' ? 'Issue' : 'PullRequest',
      } satisfies Omit<IssueCrossReferenceSource, 'kind'> & {
        kind: 'Issue' | 'PullRequest';
      },
    })),
    updatedAt: location.updatedAt,
  };
  if (location.isPullRequest) {
    const detail = await repository.getPullRequestDetail(location.url);
    if (detail === null)
      throw new Error(`Pull request detail unavailable for ${location.url}`);
    const ciStatus = await repository.getOpenPullRequestCiStatus(location.url);
    return {
      ...base,
      pullRequest: {
        mergeStatus: ciStatus === null ? null : mergeStatusOf(ciStatus),
        files: changedFilesOf(detail.files),
        commits: await repository.getPullRequestCommits(location.url),
      },
      relatedPullRequests: [],
    };
  }
  const relatedPullRequests = await repository.findRelatedOpenPRs(
    location.url,
    {
      includeCiStatusUnavailable: true,
    },
  );
  return {
    ...base,
    pullRequest: null,
    relatedPullRequests: await Promise.all(
      relatedPullRequests.map((related) =>
        relatedPullRequestOf(repository, related),
      ),
    ),
  };
};

export const consoleProjectItemDetailRead =
  (dependencies: {
    projectItemLocator: ConsoleProjectItemLocator;
    resolveContentRepository: (
      url: string,
    ) => ConsoleProjectItemContentRepository;
  }) =>
  async (
    projectCode: string,
    projectItemId: string,
  ): Promise<ConsoleProjectItemDetailReadResult> => {
    const located = await dependencies.projectItemLocator.locate(
      projectCode,
      projectItemId,
    );
    if (located.kind !== 'found') return located;
    return {
      kind: 'found',
      detail: await detailOf(
        dependencies.resolveContentRepository(located.location.url),
        located.location,
        projectItemId,
      ),
    };
  };
