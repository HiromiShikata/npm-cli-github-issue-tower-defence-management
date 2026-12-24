export type Project = {
  pjcode: string;
  name: string;
  githubProjectUrl: string;
  assigneeLogin?: string;
  visibleAssigneeLogins?: string[];
  workflowBlockerStoryName?: string | null;
  statusOptions?: ProjectStatusOption[];
};

export type ProjectStatusOption = {
  name: string;
  color: string;
};

export const findAwaitingWorkspaceStatusOption = (
  statusOptions: ProjectStatusOption[] | undefined,
): ProjectStatusOption | null =>
  statusOptions?.find(
    (statusOption) => statusOption.name.toLowerCase() === 'awaiting workspace',
  ) ?? null;
