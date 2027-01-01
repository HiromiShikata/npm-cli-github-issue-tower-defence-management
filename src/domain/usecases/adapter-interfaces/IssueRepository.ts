import { Issue, Label } from '../../entities/Issue';
import { FieldOption, Project } from '../../entities/Project';
import { IssueSummary } from '../../entities/IssueSummary';
import { Member } from '../../entities/Member';
import { SearchedIssue } from '../../entities/SearchedIssue';
import { StoryObjectMap } from '../../entities/StoryObjectMap';
import { ProjectFieldWriteOutcome } from '../../entities/ProjectFieldWriteOutcome';
import { IssueUpdate } from '../../entities/IssueUpdate';

export const createActionMarkerLine = (actionId: string): string =>
  `<!-- tdpm-create-action-id: ${actionId} -->`;

export type PullRequestCiStatusAvailability = 'AVAILABLE' | 'UNAVAILABLE';

export type ProjectItemReference = {
  itemId: string;
  projectId: Project['id'];
  url: string;
  isPr: boolean;
};

export type RelatedPullRequest = {
  url: string;
  branchName: string | null;
  createdAt: Date;
  isDraft: boolean;
  isConflicted: boolean;
  mergeable: string | null;
  isPassedAllCiJob: boolean;
  isCiStateSuccess: boolean;
  isCiFailing?: boolean;
  isResolvedAllReviewComments: boolean;
  isBranchOutOfDate: boolean;
  missingRequiredCheckNames: string[];
  reviewDecision: string | null;
  ciStatusAvailability: PullRequestCiStatusAvailability;
};

export type OpenPullRequestCiStatus = {
  url: string;
  branchName: string | null;
  createdAt: string | null;
  isDraft: boolean;
  isConflicted: boolean;
  mergeable: string | null;
  isPassedAllCiJob: boolean;
  isCiStateSuccess: boolean;
  isBranchOutOfDate: boolean;
  missingRequiredCheckNames: string[];
};

export type IssueComment = {
  id: number;
  author: string;
  body: string;
  createdAt: Date;
};

export type IssueCrossReferenceSource = {
  kind: 'issue' | 'pull_request';
  repositoryNameWithOwner: string;
  number: number;
  title: string;
  state: 'open' | 'closed' | 'merged';
  stateReason: 'completed' | 'not_planned' | null;
  url: string;
};

export type IssueCrossReference = {
  referencedAt: Date;
  source: IssueCrossReferenceSource;
};

export type PullRequestFile = {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string | null;
  rawUrl: string | null;
};

export type PullRequestDetail = {
  title: string;
  state: string;
  merged: boolean;
  isDraft: boolean;
  additions: number;
  deletions: number;
  changedFiles: number;
  headRefName: string;
  baseRefName: string;
  headSha?: string;
  author: string;
  files: PullRequestFile[];
};

export type PullRequestCommit = {
  sha: string;
  message: string;
  author: string;
  authoredAt: Date;
};

export type PullRequestReviewCommentSide = 'LEFT' | 'RIGHT';

export type PullRequestReviewInlineLocation = {
  line: number;
  side: PullRequestReviewCommentSide;
};

export type PostedTextTarget = {
  kind: 'issue' | 'review' | 'reviewSummary';
  id?: number;
};

export interface IssueRepository {
  listRecentlyUpdatedIssues: (
    repositoryNameWithOwner: string,
    since?: Date | null,
  ) => Promise<IssueUpdate[]>;
  getProjectItemById: (
    projectItemId: string,
  ) => Promise<ProjectItemReference | null>;
  getAllIssues: (
    projectId: Project['id'],
    options?: { refresh: boolean },
  ) => Promise<{ issues: Issue[]; project: Project; cacheUsed: boolean }>;
  getLastIssuesFetchedAt: (projectId: Project['id']) => string | null;
  readCachedIssues: (
    projectId: Project['id'],
  ) => Promise<{ issues: Issue[]; lastFetchedAt: string } | null>;
  appendIssueToProjectCache: (
    projectId: Project['id'],
    issue: Issue,
  ) => Promise<void>;
  removeIssueFromProjectCache: (
    projectId: Project['id'],
    issue: Issue,
  ) => Promise<void>;
  getIssueByUrl: (
    url: string,
    options?: {
      bypassCache?: boolean;
      projectId?: Project['id'];
      onRequest?: () => void;
    },
  ) => Promise<Issue | null>;
  getIssueByUrlForWritePreRead: (url: string) => Promise<Issue | null>;
  getIssueBodyByUrl: (url: string) => Promise<string | null>;
  createNewIssue: (
    org: string,
    repo: string,
    title: string,
    body: string,
    assignees: Member['name'][],
    labels: Label[],
    projectId?: Project['id'],
    storyOptionName?: string,
  ) => Promise<number>;
  searchIssue: (query: {
    owner: string;
    repositoryName: string;
    type?: 'issue' | 'pr';
    state?: 'open' | 'closed' | 'all';
    title?: string;
    createdFrom?: string;
    assignee?: string;
  }) => Promise<
    {
      url: string;
      title: string;
      number: string;
    }[]
  >;
  listIssuesCreatedSince: (query: {
    owner: string;
    repositoryName: string;
    creator: string;
    title: string;
    actionId: string;
    createdNotBeforeMs: number;
  }) => Promise<
    {
      url: string;
      title: string;
      number: string;
      body: string;
      state?: string;
    }[]
  >;
  updateIssue: (issue: Issue) => Promise<void>;
  updateIssueTitle: (issue: Issue, title: string) => Promise<void>;
  updateIssueBody: (
    issue: Pick<Issue, 'org' | 'repo' | 'number'>,
    body: string,
  ) => Promise<void>;
  updateIssueCommentBody: (
    comment: Pick<Issue, 'org' | 'repo'> & { commentId: number },
    body: string,
  ) => Promise<void>;
  updateNextActionDate: (
    issueUrl: string,
    project: Project,
    date: Date,
    projectItemId?: string,
    cacheRefusedWrite?: boolean,
  ) => Promise<ProjectFieldWriteOutcome | void>;
  updateNextActionHour: (
    project: Project & {
      nextActionHour: NonNullable<Project['nextActionHour']>;
    },
    issue: Issue,
    hour: number,
    cacheRefusedWrite?: boolean,
  ) => Promise<ProjectFieldWriteOutcome | void>;
  updateProjectTextField: (
    project: Project,
    fieldId: string,
    issue: Issue,
    text: string,
    cacheRefusedWrite?: boolean,
  ) => Promise<ProjectFieldWriteOutcome | void>;
  updateStory: (
    project: Project & { story: NonNullable<Project['story']> },
    issue: Issue,
    storyId: FieldOption['id'],
    cacheRefusedWrite?: boolean,
  ) => Promise<ProjectFieldWriteOutcome | void>;
  updateStoryOptionColor: (
    project: Project & { story: NonNullable<Project['story']> },
    storyOptionId: string,
    newColor: FieldOption['color'],
  ) => Promise<void>;
  updateStatus: (
    project: Project,
    issue: Issue,
    statusId: string,
    cacheRefusedWrite?: boolean,
  ) => Promise<ProjectFieldWriteOutcome | void>;
  clearProjectField: (
    project: Project,
    fieldId: string,
    issue: Issue,
    cacheRefusedWrite?: boolean,
  ) => Promise<ProjectFieldWriteOutcome | void>;
  createComment: (issue: Issue, commentBody: string) => Promise<void>;
  updateLabels: (issue: Issue, labels: Issue['labels']) => Promise<void>;
  removeLabel: (issue: Issue, label: Label) => Promise<void>;
  getOrCreateLabel: (
    org: string,
    repo: string,
    labelName: string,
  ) => Promise<void>;
  updateAssigneeList: (
    issue: Pick<Issue, 'org' | 'repo' | 'number'>,
    assigneeList: Member['name'][],
  ) => Promise<void>;
  searchIssues: (query: string) => Promise<SearchedIssue[]>;
  isRepositoryArchived: (org: string, repo: string) => Promise<boolean>;
  getIssueSummariesByLabelAndState: (params: {
    owner: string;
    repositoryName: string;
    label: string;
    state: 'open' | 'closed';
  }) => Promise<IssueSummary[]>;
  get: (issueUrl: string, project: Project) => Promise<Issue | null>;
  update: (issue: Issue, project: Project) => Promise<void>;
  findRelatedOpenPRs: (
    issueUrl: string,
    options?: {
      bypassCache?: boolean;
      includeCiStatusUnavailable?: boolean;
      includeClosedPullRequests?: boolean;
    },
  ) => Promise<RelatedPullRequest[]>;
  findRelatedOpenPrUrls: (
    issueUrls: string[],
  ) => Promise<Map<string, string[]>>;
  getOpenPullRequest: (prUrl: string) => Promise<RelatedPullRequest | null>;
  getOpenPullRequestCiStatus: (
    prUrl: string,
  ) => Promise<OpenPullRequestCiStatus | null>;
  getOpenPullRequests: (
    prUrls: string[],
  ) => Promise<Map<string, RelatedPullRequest | null>>;
  getPullRequestChangedFilePaths: (prUrl: string) => Promise<string[]>;
  getAuthenticatedUserLogin: () => Promise<string>;
  approvePullRequest: (
    prUrl: string,
    ownerSeenHeadSha?: string | null,
    reviewBody?: string | null,
  ) => Promise<void>;
  mergePullRequest: (
    prUrl: string,
    ownerSeenHeadSha?: string | null,
  ) => Promise<void>;
  requestChangesWithInlineComment: (
    prUrl: string,
    changedFilePath: string | null,
    commentBody: string,
    inlineCommentLocation?: PullRequestReviewInlineLocation | null,
  ) => Promise<PostedTextTarget[]>;
  createPullRequestReviewComment: (
    prUrl: string,
    path: string,
    line: number,
    side: PullRequestReviewCommentSide,
    commentBody: string,
  ) => Promise<PostedTextTarget | null>;
  getPullRequestReviewBody: (
    prUrl: string,
    reviewId: number,
  ) => Promise<string | null>;
  findPullRequestReviewIdByBodyContaining: (
    prUrl: string,
    texts: string[],
  ) => Promise<number | null>;
  updatePullRequestReviewBody: (
    prUrl: string,
    reviewId: number,
    body: string,
  ) => Promise<void>;
  closePullRequest: (prUrl: string) => Promise<void>;
  closeIssueByUrl: (
    issueUrl: string,
    stateReason: 'completed' | 'not_planned',
  ) => Promise<void>;
  reopenIssueByUrl: (issueUrl: string) => Promise<void>;
  getLatestReopenedEventAt: (issue: Issue) => Promise<Date | null>;
  getIssueBodyEditHistory: (issueUrl: string) => Promise<string[]>;
  deletePullRequestBranch: (prUrl: string, branchName: string) => Promise<void>;
  createCommentByUrl: (
    issueOrPrUrl: string,
    commentBody: string,
  ) => Promise<IssueComment>;
  getAllOpened: (project: Project) => Promise<Issue[]>;
  getStoryObjectMap: (project: Project) => Promise<StoryObjectMap>;
  addIssueToProject: (project: Project, issueUrl: string) => Promise<string>;
  removeIssueFromProject: (project: Project, issueUrl: string) => Promise<void>;
  updateStoryByProjectItemId: (
    project: Project & { story: NonNullable<Project['story']> },
    projectItemId: string,
    storyOptionId: string,
  ) => Promise<void>;
  setDependedIssueUrl: (
    prUrl: string,
    project: Project,
    issueUrl: string,
  ) => Promise<void>;
  replaceDependedIssueUrlField: (
    project: Project,
    issue: Issue,
    dependedIssueUrl: string | null,
    cacheRefusedWrite?: boolean,
  ) => Promise<ProjectFieldWriteOutcome | void>;
  setIssueAgentField: (
    issueUrl: string,
    project: Project,
    agentOptionId: string,
  ) => Promise<ProjectFieldWriteOutcome>;
  getIssueOrPullRequestBody: (url: string) => Promise<string>;
  getIssueOrPullRequestComments: (
    url: string,
    options?: { issueUpdatedAt?: Date; bypassCache?: boolean },
  ) => Promise<IssueComment[]>;
  listPullRequestReviewComments: (pullRequestUrl: string) => Promise<
    Array<{
      id?: number;
      path: string;
      line: number;
      side: PullRequestReviewCommentSide;
      body: string;
      createdAt: Date;
    }>
  >;
  getIssueOrPullRequestCrossReferences: (
    url: string,
  ) => Promise<IssueCrossReference[]>;
  getPullRequestDetail: (prUrl: string) => Promise<PullRequestDetail | null>;
  getPullRequestCommits: (prUrl: string) => Promise<PullRequestCommit[]>;
  getIssueOrPullRequestState: (url: string) => Promise<{
    state: string;
    merged: boolean;
    isPullRequest: boolean;
    title: string;
    stateReason: string;
  }>;
  getPullRequestSummary: (prUrl: string) => Promise<{
    title: string;
    body: string;
    additions: number;
    deletions: number;
    changedFiles: number;
  } | null>;
  updateBranch: (prUrl: string) => Promise<boolean>;
  deleteAllCommentsByUrl: (
    issueOrPrUrl: string,
    commentIds?: readonly (number | string)[],
  ) => Promise<void>;
}
