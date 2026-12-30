export type Project = {
  pjcode: string;
  name: string;
  githubProjectUrl: string;
  defaultNameWithOwner?: string | null;
  assigneeLogin?: string;
  visibleAssigneeLogins?: string[];
  workflowBlockerStoryName?: string | null;
  statusOptions?: ProjectStatusOption[];
  agentOptions?: ProjectAgentOption[];
};

export type ProjectStatusOption = {
  name: string;
  color: string;
};

export type ProjectAgentOption = {
  name: string;
  color: string;
};

export const findAwaitingWorkspaceStatusOption = (
  statusOptions: ProjectStatusOption[] | null,
): ProjectStatusOption | null =>
  statusOptions?.find(
    (statusOption) => statusOption.name.toLowerCase() === 'awaiting workspace',
  ) ?? null;
