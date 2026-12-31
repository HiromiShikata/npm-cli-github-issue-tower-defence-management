export type ConsoleProjectItemState = 'open' | 'closed' | 'merged';

export type ConsoleProjectItemStateReason = 'completed' | 'not_planned';

export type ConsoleComment = {
  commentId: string;
  author: string;
  body: string;
  createdAt: Date;
};

export type ConsoleCrossReferenceSource = {
  kind: 'Issue' | 'PullRequest';
  repositoryNameWithOwner: string;
  number: number;
  title: string;
  state: ConsoleProjectItemState;
  stateReason: ConsoleProjectItemStateReason | null;
  url: string;
};

export type ConsoleCrossReference = {
  referencedAt: Date;
  source: ConsoleCrossReferenceSource;
};

export type ConsoleChangedFile = {
  path: string;
  additions: number;
  deletions: number;
  status: string;
  patch: string | null;
  rawUrl: string | null;
};

export type ConsoleCommit = {
  sha: string;
  message: string;
  author: string;
  authoredAt: Date;
};

export type ConsoleMergeableStatus = 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';

export type ConsolePullRequestMergeStatus = {
  isConflicted: boolean;
  mergeableStatus: ConsoleMergeableStatus;
  isPassedAllCiJob: boolean;
  isCiStateSuccess: boolean;
  isBranchOutOfDate: boolean;
  missingRequiredCheckNames: string[];
};

export type ConsolePullRequestContent = {
  mergeStatus: ConsolePullRequestMergeStatus | null;
  files: ConsoleChangedFile[];
  commits: ConsoleCommit[];
};

export type ConsolePullRequestSummary = {
  title: string;
  body: string;
  additions: number;
  deletions: number;
  changedFiles: number;
};

export type ConsoleRelatedPullRequest = {
  url: string;
  branchName: string | null;
  createdAt: Date;
  isDraft: boolean;
  isResolvedAllReviewComments: boolean;
  isCiStatusAvailable: boolean;
  mergeStatus: ConsolePullRequestMergeStatus;
  summary: ConsolePullRequestSummary | null;
  files: ConsoleChangedFile[];
  commits: ConsoleCommit[];
};

export type ConsoleProjectItemDetail = {
  projectItemId: string;
  url: string;
  title: string;
  body: string;
  labels: string[];
  state: ConsoleProjectItemState;
  stateReason: ConsoleProjectItemStateReason | null;
  comments: ConsoleComment[];
  crossReferences: ConsoleCrossReference[];
  pullRequest: ConsolePullRequestContent | null;
  relatedPullRequests: ConsoleRelatedPullRequest[];
  issueOperationsEnabled?: boolean;
  updatedAt: Date;
};
