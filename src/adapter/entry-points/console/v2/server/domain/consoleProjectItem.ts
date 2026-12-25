export type ConsoleProjectItemKind = 'Issue' | 'PullRequest';

type ConsoleProjectItemCore = {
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
};

type ConsoleProjectItemOptionalFields = {
  isClosed?: boolean;
  assigneeLogins?: string[];
  dependedIssueUrls?: string[];
  statusLabelTargetStatus?: string | null;
  hasStatusLabelMismatch?: boolean;
};

export type ConsoleProjectItem =
  | ConsoleProjectItemCore
  | (ConsoleProjectItemCore & ConsoleProjectItemOptionalFields);
