import type { PendingOperationValue } from './PendingOperation';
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
  | { type: 'OkAndAwaitingWorkspace'; statusName?: string }
  | { type: 'Comment'; body: string }
  | { type: 'CommentAndAwaitingWorkspace'; body: string }
  | { type: 'CommentAndClose'; body: string }
  | { type: 'ConfirmedAndClose' }
  | {
      type: 'CreateTaskStatus';
      nameWithOwner: string;
      title: string;
      commentBody?: string;
      itemUrl?: string;
      itemTitle?: string;
    }
  | { type: 'CloseNotPlanned' }
  | { type: 'DeleteAllComments' }
  | {
      type: 'SaveReactivationTrigger';
      dependedIssueUrls: string[];
      nextActionDate: Date | null;
      nextActionHour: number | null;
    };

type ProjectItemActionValue = {
  [Kind in PendingOperationValue['kind']]: {
    kind: Kind;
    value: Extract<
      PendingOperationValue,
      { kind: Kind }
    > extends infer Operation
      ? Operation extends { kind: Kind }
        ? Omit<Operation, 'kind'>
        : never
      : never;
  };
}[PendingOperationValue['kind']];

export type ProjectItemActionChange = ProjectItemActionValue;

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
  kind: 'NextActionDate',
  value: { nextActionDate: nextActionDate.toISOString().slice(0, 10) },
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
        kind: 'NextActionHour',
        value: { nextActionHour: nextHour % 24 },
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

const buildCommentChanges = (
  body: string,
  additionalChanges: ProjectItemActionChange[] = [],
): ProjectItemActionChange[] =>
  body.trim() === ''
    ? additionalChanges
    : [{ kind: 'Comment', value: { commentBody: body } }, ...additionalChanges];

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
          kind: 'Status',
          value: { statusName: action.statusName, commentBody: null },
        },
      ];
    case 'SetInTmuxByHuman':
      return [
        {
          kind: 'InTmuxByHuman',
          value: {},
        },
      ];
    case 'SetStory':
      return [
        {
          kind: 'Story',
          value: { storyOptionId: action.storyOptionId },
        },
      ];
    case 'Close':
      return [{ kind: 'Close', value: { isClosed: true } }];
    case 'OkAndAwaitingWorkspace':
      return [
        {
          kind: 'Status',
          value: {
            statusName: action.statusName ?? 'Awaiting Workspace',
            commentBody: 'ok',
          },
        },
      ];
    case 'Comment':
      return buildCommentChanges(action.body);
    case 'CommentAndAwaitingWorkspace':
      return action.body.trim() === ''
        ? [
            {
              kind: 'Status',
              value: {
                statusName: 'Awaiting Workspace',
                commentBody: null,
              },
            },
          ]
        : [
            {
              kind: 'Status',
              value: {
                statusName: 'Awaiting Workspace',
                commentBody: action.body,
              },
            },
          ];
    case 'CommentAndClose':
      return buildCommentChanges(action.body, [
        { kind: 'Close', value: { isClosed: true } },
      ]);
    case 'ConfirmedAndClose':
      return buildCommentChanges('confirmed', [
        { kind: 'Close', value: { isClosed: true } },
      ]);
    case 'CreateTaskStatus':
      return [
        {
          kind: 'CreateTaskStatus',
          value: {
            nameWithOwner: action.nameWithOwner,
            title: action.title,
            ...(action.commentBody === undefined
              ? {}
              : { commentBody: action.commentBody }),
            ...(action.itemUrl === undefined
              ? {}
              : { itemUrl: action.itemUrl }),
            ...(action.itemTitle === undefined
              ? {}
              : { itemTitle: action.itemTitle }),
          },
        },
      ];
    case 'CloseNotPlanned':
      return [
        { kind: 'Close', value: { isClosed: true, closeReason: 'notPlanned' } },
      ];
    case 'DeleteAllComments':
      return [{ kind: 'DeleteAllComments', value: {} }];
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
          kind: 'DependedIssue',
          value: {
            dependedIssueUrls: action.dependedIssueUrls,
            replaceExisting: true,
          },
        });
      }
      if (
        projectItem.nextActionDate?.getTime() !==
        action.nextActionDate?.getTime()
      ) {
        changes.push({
          kind: 'NextActionDate',
          value: {
            nextActionDate:
              action.nextActionDate?.toISOString().slice(0, 10) ?? null,
          },
        });
      }
      if (projectItem.nextActionHour !== action.nextActionHour) {
        changes.push({
          kind: 'NextActionHour',
          value: { nextActionHour: action.nextActionHour },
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
  action.type !== 'Comment' &&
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
