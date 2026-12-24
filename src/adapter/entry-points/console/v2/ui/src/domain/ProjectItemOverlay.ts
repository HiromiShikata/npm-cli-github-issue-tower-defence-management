import type {
  PendingOperation,
  ProjectItemFieldChange,
} from './PendingOperation';
import type { ProjectItem } from './ProjectItem';

const dependedIssueUrlsFromCommaSeparatedValue = (
  dependedIssueUrl: string,
): string[] =>
  dependedIssueUrl
    .split(',')
    .map((url) => url.trim())
    .filter(Boolean);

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
    case 'dependedIssueUrls':
      return { ...item, dependedIssueUrls: change.dependedIssueUrls };
    case 'none':
      return item;
  }
};

const applyPendingOperation = (
  item: ProjectItem,
  operation: PendingOperation,
): ProjectItem => {
  if ('value' in operation && operation.value !== undefined) {
    switch (operation.kind) {
      case 'Status':
        if (!('statusName' in operation.value)) return item;
        return { ...item, status: operation.value.statusName };
      case 'Story':
        if (!('storyOptionId' in operation.value)) return item;
        return { ...item, storyOptionId: operation.value.storyOptionId };
      case 'DeleteStory':
        return { ...item, storyOptionId: null };
      case 'Agent':
        if (!('agentOptionId' in operation.value)) return item;
        return { ...item, agent: operation.value.agentOptionId };
      case 'NextActionDate': {
        if (!('nextActionDate' in operation.value)) return item;
        if (operation.value.nextActionDate === null) {
          return { ...item, nextActionDate: null };
        }
        const [year, month, day] = operation.value.nextActionDate
          .split('-')
          .map(Number);
        return {
          ...item,
          nextActionDate: new Date(Date.UTC(year, month - 1, day)),
        };
      }
      case 'NextActionHour':
        if (!('nextActionHour' in operation.value)) return item;
        return { ...item, nextActionHour: operation.value.nextActionHour };
      case 'DependedIssue': {
        if (
          !('dependedIssueUrl' in operation.value) ||
          !('replaceExisting' in operation.value)
        ) {
          return item;
        }
        const parsedDependedIssueUrls =
          dependedIssueUrlsFromCommaSeparatedValue(
            operation.value.dependedIssueUrl,
          );
        const dependedIssueUrls = operation.value.replaceExisting
          ? parsedDependedIssueUrls
          : [
              ...item.dependedIssueUrls,
              ...parsedDependedIssueUrls.filter(
                (url, index, urls) =>
                  urls.indexOf(url) === index &&
                  !item.dependedIssueUrls.includes(url),
              ),
            ];
        return { ...item, dependedIssueUrls };
      }
      case 'InTmuxByHuman':
        return { ...item, status: 'in tmux by human' };
      case 'Close':
        return { ...item, isClosed: true };
      default:
        return item;
    }
  }
  return applyProjectItemFieldChange(item, operation.change);
};

export const overlayProjectItemWithPendingOperations = (
  serverItem: ProjectItem,
  pendingOperations: PendingOperation[],
): ProjectItem => {
  const applicableOperations = pendingOperations.filter(
    (operation) =>
      operation.projectItemId === serverItem.projectItemId &&
      (operation.state === 'Queued' || operation.state === 'Sending'),
  );

  return applicableOperations.reduce(applyPendingOperation, serverItem);
};
