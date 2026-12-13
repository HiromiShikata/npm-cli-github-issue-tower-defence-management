import { issueReactivationTriggerIsPending } from '../../../../../../../../domain/usecases/issueReactivationTriggerIsPending';
import type { ConsoleListItem } from './types';

export const isConsoleStoryTaskReactivationPending = (
  item: ConsoleListItem,
  now: Date,
): boolean =>
  item.dependedIssueUrls.length > 0 ||
  issueReactivationTriggerIsPending(
    {
      nextActionDate:
        item.nextActionDate === null ? null : new Date(item.nextActionDate),
      nextActionHour: item.nextActionHour,
    },
    now,
  );
