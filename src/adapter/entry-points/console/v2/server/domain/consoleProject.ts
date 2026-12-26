export type ConsoleProjectStatusOption = {
  name: string;
  color: string;
};

export type ConsoleProjectAgentOption = {
  agentOptionId: string;
  name: string;
  color: string;
};

export type ConsoleProject = {
  pjcode: string;
  name: string;
  githubProjectUrl: string;
  assigneeLogin?: string;
  visibleAssigneeLogins?: string[];
  workflowBlockerStoryName?: string | null;
  statusOptions?: ConsoleProjectStatusOption[];
  agentOptions?: ConsoleProjectAgentOption[];
  nameWithOwner?: string;
  maximumPreparingIssuesCount?: number | null;
};
