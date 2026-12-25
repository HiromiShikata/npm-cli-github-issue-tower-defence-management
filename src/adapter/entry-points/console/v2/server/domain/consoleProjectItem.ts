export type ConsoleProjectItemKind = 'Issue' | 'PullRequest';

export type ConsoleProjectItem = {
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
  isClosed?: boolean;
  assigneeLogins?: string[];
  dependedIssueUrls?: string[];
  statusLabelTargetStatus?: string | null;
  hasStatusLabelMismatch?: boolean;
};
