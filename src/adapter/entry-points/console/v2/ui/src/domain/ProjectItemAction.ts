import type { PendingOperation } from './PendingOperation';
import type { ProjectItem } from './ProjectItem';
import {
  PROJECT_TAB_NAMES,
  type ProjectTabContext,
  type ProjectTabName,
  selectProjectItemsForTab,
} from './ProjectTab';

export const SNOOZE_PRESETS = [
  '+1h',
  '+3h',
  '+6h',
  '+1d',
  '+2d',
  '+3d',
  '+5d',
  '+1w',
  '+1mo',
] as const;

export type SnoozePreset = (typeof SNOOZE_PRESETS)[number];

export type ProjectItemAction =
  | { type: 'Snooze'; preset: SnoozePreset }
  | { type: 'SetStatus'; statusName: string }
  | { type: 'SetInTmuxByHuman' }
  | { type: 'SetStory'; storyOptionId: string | null }
  | { type: 'Close' }
  | { type: 'OkAndAwaitingWorkspace' }
  | { type: 'DeleteAllComments' }
  | {
      type: 'SaveReactivationTrigger';
      dependedIssueUrls: string[];
      nextActionDate: Date | null;
      nextActionHour: number | null;
    };

export type ProjectItemActionChange = Pick<PendingOperation, 'kind' | 'change'>;

const nextActionDateAtUtcMidnight = (now: Date, daysFromNow: number): Date =>
  new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + daysFromNow,
    ),
  );

const nextMonthDateAtUtcMidnight = (now: Date): Date => {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const day = now.getUTCDate();
  const lastDayOfNextMonth = new Date(
    Date.UTC(year, month + 2, 0),
  ).getUTCDate();
  return new Date(Date.UTC(year, month + 1, Math.min(day, lastDayOfNextMonth)));
};

const setNextActionDate = (nextActionDate: Date): ProjectItemActionChange => ({
  kind: 'SetNextActionDate',
  change: { field: 'nextActionDate', nextActionDate },
});

const buildSnoozeChanges = (
  preset: SnoozePreset,
  now: Date,
): ProjectItemActionChange[] => {
  const hourOffsets: Partial<Record<SnoozePreset, number>> = {
    '+1h': 1,
    '+3h': 3,
    '+6h': 6,
  };
  const hourOffset = hourOffsets[preset];
  if (hourOffset !== undefined) {
    const nextHour = now.getUTCHours() + hourOffset;
    const changes: ProjectItemActionChange[] = [
      {
        kind: 'SetNextActionDate',
        change: {
          field: 'nextActionHour',
          nextActionHour: nextHour % 24,
        },
      },
    ];
    if (nextHour >= 24) {
      changes.push(setNextActionDate(nextActionDateAtUtcMidnight(now, 1)));
    }
    return changes;
  }

  const dayOffsets: Partial<Record<SnoozePreset, number>> = {
    '+1d': 1,
    '+2d': 2,
    '+3d': 3,
    '+5d': 5,
    '+1w': 7,
  };
  const dayOffset = dayOffsets[preset];
  if (dayOffset !== undefined) {
    return [setNextActionDate(nextActionDateAtUtcMidnight(now, dayOffset))];
  }

  return [setNextActionDate(nextMonthDateAtUtcMidnight(now))];
};

export const buildProjectItemActionChanges = (
  action: ProjectItemAction,
  projectItem: ProjectItem,
  now: Date,
): ProjectItemActionChange[] => {
  switch (action.type) {
    case 'Snooze':
      return buildSnoozeChanges(action.preset, now);
    case 'SetStatus':
      return [
        {
          kind: 'SetStatus',
          change: { field: 'status', status: action.statusName },
        },
      ];
    case 'SetInTmuxByHuman':
      return [
        {
          kind: 'SetInTmuxByHuman',
          change: { field: 'status', status: 'In Tmux by human' },
        },
      ];
    case 'SetStory':
      return [
        {
          kind: 'SetStory',
          change: {
            field: 'storyOptionId',
            storyOptionId: action.storyOptionId,
          },
        },
      ];
    case 'Close':
      return [{ kind: 'Close', change: { field: 'isClosed', isClosed: true } }];
    case 'OkAndAwaitingWorkspace':
      return [
        {
          kind: 'OkAndAwaitingWorkspace',
          change: { field: 'status', status: 'Awaiting Workspace' },
        },
      ];
    case 'DeleteAllComments':
      return [{ kind: 'DeleteAllComments', change: { field: 'none' } }];
    case 'SaveReactivationTrigger': {
      const changes: ProjectItemActionChange[] = [];
      if (
        projectItem.dependedIssueUrls.length !==
          action.dependedIssueUrls.length ||
        projectItem.dependedIssueUrls.some(
          (url, index) => url !== action.dependedIssueUrls[index],
        )
      ) {
        changes.push({
          kind: 'SetDependedIssueUrl',
          change: {
            field: 'dependedIssueUrls',
            dependedIssueUrls: action.dependedIssueUrls,
          },
        });
      }
      if (
        projectItem.nextActionDate?.getTime() !==
        action.nextActionDate?.getTime()
      ) {
        changes.push({
          kind: 'SetNextActionDate',
          change: {
            field: 'nextActionDate',
            nextActionDate: action.nextActionDate,
          },
        });
      }
      if (projectItem.nextActionHour !== action.nextActionHour) {
        changes.push({
          kind: 'SetNextActionDate',
          change: {
            field: 'nextActionHour',
            nextActionHour: action.nextActionHour,
          },
        });
      }
      return changes;
    }
  }
};

export const doesProjectItemActionAdvance = (
  action: ProjectItemAction,
  tab: ProjectTabName,
): boolean =>
  action.type !== 'DeleteAllComments' &&
  action.type !== 'SaveReactivationTrigger' &&
  (action.type !== 'Snooze' || tab === 'TodoByHuman');

export const selectNextProjectItem = (
  itemsBeforeAction: ProjectItem[],
  actedProjectItemId: string,
  itemsAfterAction: ProjectItem[],
): ProjectItem | null => {
  const actedIndex = itemsBeforeAction.findIndex(
    (item) => item.projectItemId === actedProjectItemId,
  );
  if (actedIndex === -1) {
    return itemsAfterAction[1] ?? null;
  }
  const candidates = itemsBeforeAction.slice(actedIndex + 1);
  for (const candidate of candidates) {
    const survivingItem = itemsAfterAction.find(
      (item) =>
        item.projectItemId === candidate.projectItemId &&
        item.projectItemId !== actedProjectItemId,
    );
    if (survivingItem !== undefined) return survivingItem;
  }
  return null;
};

export const selectNextNonEmptyProjectTab = (
  tab: ProjectTabName,
  items: ProjectItem[],
  context: ProjectTabContext,
): ProjectTabName | null => {
  const tabIndex = PROJECT_TAB_NAMES.indexOf(tab);
  for (const candidate of PROJECT_TAB_NAMES.slice(tabIndex + 1)) {
    if (
      candidate !== 'Stories' &&
      selectProjectItemsForTab(candidate, items, context).length > 0
    ) {
      return candidate;
    }
  }
  return null;
};
