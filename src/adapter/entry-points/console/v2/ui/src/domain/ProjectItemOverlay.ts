import type { ProjectOrItemPendingOperation } from './PendingOperation';
import type { ProjectItem } from './ProjectItem';

const applyPendingOperation = (
  item: ProjectItem,
  operation: ProjectOrItemPendingOperation,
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
        return {
          ...item,
          nextActionDate: new Date(operation.value.nextActionDate),
        };
      }
      case 'NextActionHour':
        if (!('nextActionHour' in operation.value)) return item;
        return { ...item, nextActionHour: operation.value.nextActionHour };
      case 'DependedIssue': {
        if (
          !('dependedIssueUrls' in operation.value) ||
          !('replaceExisting' in operation.value)
        ) {
          return item;
        }
        const dependedIssueUrls = operation.value.replaceExisting
          ? operation.value.dependedIssueUrls
          : [
              ...item.dependedIssueUrls,
              ...operation.value.dependedIssueUrls.filter(
                (url, index, urls) =>
                  urls.indexOf(url) === index &&
                  !item.dependedIssueUrls.includes(url),
              ),
            ];
        return { ...item, dependedIssueUrls };
      }
      case 'InTmuxByHuman':
        return { ...item, status: 'In Tmux by human' };
      case 'Close':
        if (!('isClosed' in operation.value)) return item;
        return { ...item, isClosed: operation.value.isClosed };
      default:
        return item;
    }
  }
  return item;
};

export const overlayProjectItemWithPendingOperations = (
  serverItem: ProjectItem,
  pendingOperations: ProjectOrItemPendingOperation[],
): ProjectItem => {
  const applicableOperations = pendingOperations.filter(
    (operation) =>
      operation.projectItemId === serverItem.projectItemId &&
      (operation.state === 'Queued' || operation.state === 'Sending'),
  );

  return applicableOperations.reduce(applyPendingOperation, serverItem);
};
