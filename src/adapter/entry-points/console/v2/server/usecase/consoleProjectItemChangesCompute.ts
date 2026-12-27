import type { ConsoleChange } from '../domain/consoleChangeLog';
import type { ConsoleProjectItem } from '../domain/consoleProjectItem';

export const consoleProjectItemEquals = (
  left: ConsoleProjectItem,
  right: ConsoleProjectItem,
): boolean =>
  left.projectItemId === right.projectItemId &&
  left.kind === right.kind &&
  left.number === right.number &&
  left.title === right.title &&
  left.status === right.status &&
  left.storyOptionId === right.storyOptionId &&
  left.agent === right.agent &&
  left.nextActionDate === right.nextActionDate &&
  left.nextActionHour === right.nextActionHour &&
  left.updatedAt === right.updatedAt &&
  left.isClosed === right.isClosed &&
  left.assigneeLogins.join('\0') === right.assigneeLogins.join('\0') &&
  left.dependedIssueUrls.join('\0') === right.dependedIssueUrls.join('\0') &&
  left.statusLabelTargetStatus === right.statusLabelTargetStatus &&
  left.hasStatusLabelMismatch === right.hasStatusLabelMismatch &&
  left.url === right.url &&
  left.repositoryNameWithOwner === right.repositoryNameWithOwner &&
  (left.labels ?? []).join('\0') === (right.labels ?? []).join('\0') &&
  (left.relatedOpenPullRequestUrls ?? []).join('\0') ===
    (right.relatedOpenPullRequestUrls ?? []).join('\0') &&
  left.createdAt === right.createdAt &&
  left.executiveSummary === right.executiveSummary;

export const consoleProjectItemChangesCompute = (
  recordedProjectItems: ConsoleProjectItem[],
  currentProjectItems: ConsoleProjectItem[],
): ConsoleChange[] => {
  const recordedById = new Map(
    recordedProjectItems.map((projectItem) => [
      projectItem.projectItemId,
      projectItem,
    ]),
  );
  const currentIds = new Set(
    currentProjectItems.map((projectItem) => projectItem.projectItemId),
  );
  const changes: ConsoleChange[] = [];

  for (const projectItem of currentProjectItems) {
    const recordedProjectItem = recordedById.get(projectItem.projectItemId);
    if (
      recordedProjectItem === undefined ||
      !consoleProjectItemEquals(recordedProjectItem, projectItem)
    ) {
      changes.push({ kind: 'upsert', projectItem });
    }
  }
  for (const projectItem of recordedProjectItems) {
    if (!currentIds.has(projectItem.projectItemId)) {
      changes.push({
        kind: 'delete',
        projectItemId: projectItem.projectItemId,
      });
    }
  }
  return changes;
};
