export type ConsoleProjectItemKind = 'Issue' | 'PullRequest';

type ConsoleProjectItemBase = {
  projectItemId: string;
  kind: ConsoleProjectItemKind;
  number: number;
  title: string;
  status: string;
  storyOptionId: string | null;
  agent: string | null;
  nextActionDate: string | null;
  nextActionHour: number | null;
  updatedAt: string;
  isClosed: boolean;
  assigneeLogins: string[];
  dependedIssueUrls: string[];
  statusLabelTargetStatus: string | null;
  hasStatusLabelMismatch: boolean;
};

type ConsoleProjectItemDetails = {
  url?: string;
  repositoryNameWithOwner?: string;
  labels?: string[];
  relatedOpenPullRequestUrls?: string[];
  createdAt?: string;
  executiveSummary?: string | null;
};

export type ConsoleProjectItem =
  ConsoleProjectItemBase | (ConsoleProjectItemBase & ConsoleProjectItemDetails);
