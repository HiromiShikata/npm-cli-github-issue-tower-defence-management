export type GithubIssueReference = {
  owner: string;
  repo: string;
  number: number;
  url: string;
};

export type StoryGateIssueState = 'OPEN' | 'CLOSED';

export type StoryGateIssue = {
  url: string;
  state: StoryGateIssueState;
  body: string;
  labels: string[];
};

export type StoryGateIssueComment = {
  url: string;
  createdAt: string;
  body: string;
};

export type ClosingPullRequestState = 'OPEN' | 'CLOSED' | 'MERGED';

export type ClosingPullRequest = {
  url: string;
  state: ClosingPullRequestState;
};

export type ProjectSingleSelectOption = {
  id: string;
  name: string;
  color: string;
};

export type ProjectSingleSelectField = {
  fieldId: string;
  options: ProjectSingleSelectOption[];
};

export type IssueProjectItem = {
  projectId: string;
  itemId: string;
  storyField: ProjectSingleSelectField | null;
  storyName: string | null;
  agentField: ProjectSingleSelectField | null;
  agentName: string | null;
  statusField: ProjectSingleSelectField | null;
  statusName: string | null;
};

export type IssueProjectItemsSnapshot = {
  state: StoryGateIssueState;
  items: IssueProjectItem[];
};

export type ProjectItemSingleSelectValueUpdate = {
  projectId: string;
  itemId: string;
  fieldId: string;
  optionId: string;
  issueUrl?: string;
  isStatusField?: boolean;
};

export class StoryGateGithubRequestError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'StoryGateGithubRequestError';
    this.status = status;
  }
}

export class StoryGateGithubRateLimitError extends StoryGateGithubRequestError {
  readonly resetAt: string | null;

  constructor(message: string, status: number, resetAt: string | null) {
    super(message, status);
    this.name = 'StoryGateGithubRateLimitError';
    this.resetAt = resetAt;
  }
}

export interface StoryGateIssueRepository {
  findIssue(issue: GithubIssueReference): Promise<StoryGateIssue | null>;
  listIssueComments(
    issue: GithubIssueReference,
  ): Promise<StoryGateIssueComment[]>;
  findIssueProjectItems(
    issue: GithubIssueReference,
  ): Promise<IssueProjectItemsSnapshot | null>;
  listClosingPullRequests(
    issue: GithubIssueReference,
  ): Promise<ClosingPullRequest[]>;
  updateProjectItemSingleSelectValue(
    update: ProjectItemSingleSelectValueUpdate,
  ): Promise<void>;
}
