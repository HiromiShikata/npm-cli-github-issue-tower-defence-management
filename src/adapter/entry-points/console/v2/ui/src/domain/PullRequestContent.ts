export type ChangedFile = {
  path: string;
  additions: number;
  deletions: number;
  status: string;
  patch: string | null;
  rawUrl: string | null;
};

export type Commit = {
  sha: string;
  message: string;
  author: string;
  authoredAt: Date;
};

export type MergeableStatus = 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';

export type PullRequestMergeStatus = {
  isConflicted: boolean;
  mergeableStatus: MergeableStatus;
  isPassedAllCiJob: boolean;
  isCiStateSuccess: boolean;
  isBranchOutOfDate: boolean;
  missingRequiredCheckNames: string[];
};

export type PullRequestContent = {
  mergeStatus: PullRequestMergeStatus | null;
  files: ChangedFile[];
  commits: Commit[];
};

export type PullRequestSummary = {
  title: string;
  body: string;
  additions: number;
  deletions: number;
  changedFiles: number;
};

export type RelatedPullRequest = {
  url: string;
  branchName: string | null;
  createdAt: Date;
  isDraft: boolean;
  isResolvedAllReviewComments: boolean;
  isCiStatusAvailable: boolean;
  mergeStatus: PullRequestMergeStatus;
  summary: PullRequestSummary | null;
  files: ChangedFile[];
  commits: Commit[];
};
