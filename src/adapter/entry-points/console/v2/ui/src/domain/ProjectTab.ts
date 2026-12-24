import type { ProjectItem } from './ProjectItem';
import type { Story } from './Story';

export const PROJECT_TAB_NAMES = [
  'TodoByHuman',
  'AwaitingOwner',
  'FailedPreparation',
  'WorkflowBlocker',
  'Queued',
  'Stories',
] as const;
export type ProjectTabName = (typeof PROJECT_TAB_NAMES)[number];
export type ProjectTabContext = {
  assigneeLogin: string;
  workflowBlockerStoryName: string | null;
  stories: Story[];
  now: Date;
};

const isActionableProjectItem = (
  item: ProjectItem,
  context: ProjectTabContext,
): boolean =>
  !item.isClosed &&
  item.assigneeLogins.includes(context.assigneeLogin) &&
  item.dependedIssueUrls.length === 0 &&
  item.nextActionDate === null &&
  item.nextActionHour === null;

const isReactivationTriggerPending = (
  item: ProjectItem,
  now: Date,
): boolean => {
  const tomorrowStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
  );
  return (
    (item.nextActionDate !== null && item.nextActionDate >= tomorrowStart) ||
    (item.nextActionHour !== null && now.getUTCHours() < item.nextActionHour)
  );
};

const hasWorkflowBlockerStory = (
  item: ProjectItem,
  context: ProjectTabContext,
): boolean => {
  const target = context.workflowBlockerStoryName?.toLowerCase() ?? '';
  const story = context.stories.find(
    (candidate) => candidate.storyOptionId === item.storyOptionId,
  );
  return (
    target !== '' &&
    (item.title.toLowerCase() === target ||
      (story != null && story.name.toLowerCase() === target))
  );
};

export const isProjectItemInTab = (
  tab: ProjectTabName,
  item: ProjectItem,
  context: ProjectTabContext,
): boolean => {
  if (tab === 'Stories') return item.storyOptionId !== null && !item.isClosed;
  if (tab === 'WorkflowBlocker')
    return !item.isClosed && hasWorkflowBlockerStory(item, context);
  if (tab === 'AwaitingOwner')
    return (
      !item.isClosed &&
      item.assigneeLogins.includes(context.assigneeLogin) &&
      item.dependedIssueUrls.length === 0 &&
      item.status?.toLowerCase() === 'awaiting owner'
    );
  if (tab === 'FailedPreparation')
    return (
      !item.isClosed &&
      item.assigneeLogins.includes(context.assigneeLogin) &&
      item.nextActionDate === null &&
      item.nextActionHour === null &&
      item.status === 'Failed Preparation'
    );
  if (tab === 'Queued')
    return (
      !item.isClosed &&
      item.assigneeLogins.includes(context.assigneeLogin) &&
      (item.status === 'Awaiting Workspace' || item.status === 'Preparation') &&
      !item.hasStatusLabelMismatch &&
      item.dependedIssueUrls.length === 0 &&
      !isReactivationTriggerPending(item, context.now)
    );
  return (
    isActionableProjectItem(item, context) &&
    (item.status === 'Todo by human' ||
      item.status === 'Todo' ||
      item.statusLabelTargetStatus === 'Todo by human' ||
      item.statusLabelTargetStatus === 'Todo')
  );
};

export const selectProjectItemsForTab = (
  tab: ProjectTabName,
  items: ProjectItem[],
  context: ProjectTabContext,
): ProjectItem[] =>
  items.filter((item) => isProjectItemInTab(tab, item, context));
