import type {
  PendingOperation,
  ProjectItemFieldChange,
} from './PendingOperation';
import type { ProjectItem } from './ProjectItem';

export const applyProjectItemFieldChange = (
  item: ProjectItem,
  change: ProjectItemFieldChange,
): ProjectItem => {
  switch (change.field) {
    case 'status':
      return { ...item, status: change.status };
    case 'storyOptionId':
      return { ...item, storyOptionId: change.storyOptionId };
    case 'agent':
      return { ...item, agent: change.agent };
    case 'nextActionDate':
      return { ...item, nextActionDate: change.nextActionDate };
    case 'nextActionHour':
      return { ...item, nextActionHour: change.nextActionHour };
    case 'isClosed':
      return { ...item, isClosed: change.isClosed };
  }
};

export const overlayProjectItemWithPendingOperations = (
  serverItem: ProjectItem,
  pendingOperations: PendingOperation[],
): ProjectItem =>
  pendingOperations
    .filter((operation) => operation.projectItemId === serverItem.projectItemId)
    .reduce(
      (item, operation) => applyProjectItemFieldChange(item, operation.change),
      serverItem,
    );
