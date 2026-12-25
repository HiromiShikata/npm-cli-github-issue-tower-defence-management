export const PROJECT_ITEM_KINDS = ['Issue', 'PullRequest'] as const;

export type ProjectItemKind = (typeof PROJECT_ITEM_KINDS)[number];

export type ProjectItem = {
  projectItemId: string;
  kind: ProjectItemKind;
  number: number;
  title: string;
  status: string | null;
  storyOptionId: string | null;
  agent: string | null;
  nextActionDate: Date | null;
  nextActionHour: number | null;
  updatedAt: Date;
  isClosed: boolean;
  assigneeLogins: string[];
  dependedIssueUrls: string[];
  statusLabelTargetStatus: string | null;
  hasStatusLabelMismatch: boolean;
  repositoryNameWithOwner?: string;
  createdAt?: Date;
  executiveSummary?: string | null;
  boardPosition?: number;
};

export const restrictProjectItemsToVisibleAssignees = (
  items: ProjectItem[],
  visibleAssigneeLogins: string[] | null,
): ProjectItem[] => {
  if (visibleAssigneeLogins == null || visibleAssigneeLogins.length === 0) {
    return items;
  }

  return items.filter((item) =>
    item.assigneeLogins.some((login) => visibleAssigneeLogins.includes(login)),
  );
};
