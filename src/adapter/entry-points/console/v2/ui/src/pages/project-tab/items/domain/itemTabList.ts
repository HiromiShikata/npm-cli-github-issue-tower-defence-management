import {
  findAwaitingWorkspaceStatusOption,
  type Project,
} from '../../../../domain/Project';
import {
  type ProjectItem,
  restrictProjectItemsToVisibleAssignees,
} from '../../../../domain/ProjectItem';
import {
  type ProjectTabName,
  selectProjectItemsForTab,
} from '../../../../domain/ProjectTab';
import type { Story } from '../../../../domain/Story';
import { formatFullTimestamp, formatRelativeTime } from './relativeTime';

export type ItemTabName =
  | 'Todo by human'
  | 'Awaiting Owner'
  | 'Failed Preparation'
  | 'Workflow Blocker'
  | 'Queued';
export type ItemTabRow = {
  projectItemId: string;
  kind: 'Issue' | 'PullRequest';
  number: number;
  title: string;
  repositoryName: string | null;
  openedRelative: string | null;
  openedFull: string | null;
  status: string;
  statusColor: string;
  agent: string | null;
  agentColor: string;
  nextActionDate: string | null;
  nextActionHour: number | null;
  dependedIssueUrls: string[];
  executiveSummary: string | null;
};
export type ItemTabGroup = {
  storyOptionId: string | null;
  storyName: string;
  storyColor: string;
  rows: ItemTabRow[];
};
export type ItemTabAgentOption = { name: string; count: number };
export type ItemTabList = {
  groups: ItemTabGroup[];
  agentOptions: ItemTabAgentOption[];
  selectedAgent: string | null;
  okAndAwaitingWorkspaceColor: string | null;
};
const tabMap: Record<ItemTabName, ProjectTabName> = {
  'Todo by human': 'TodoByHuman',
  'Awaiting Owner': 'AwaitingOwner',
  'Failed Preparation': 'FailedPreparation',
  'Workflow Blocker': 'WorkflowBlocker',
  Queued: 'Queued',
};
const excluded: Record<ItemTabName, string[]> = {
  'Todo by human': ['done'],
  'Awaiting Owner': ['awaiting owner', 'done'],
  'Failed Preparation': [
    'failed preparation',
    'done',
    'preparation',
    'icebox',
    'in tmux by human',
  ],
  'Workflow Blocker': ['done'],
  Queued: [],
};
const arrangeItemTabItemsByStory = (
  stories: Story[],
  items: ProjectItem[],
  preserveItemInputOrder: boolean,
) => {
  const storyByOptionId = new Map(
    stories.map((story) => [story.storyOptionId, story]),
  );
  const itemsByStory = new Map<string, ProjectItem[]>();
  const unknownStoryItems: ProjectItem[] = [];
  for (const item of items) {
    const story =
      item.storyOptionId === null
        ? undefined
        : storyByOptionId.get(item.storyOptionId);
    if (!story) {
      unknownStoryItems.push(item);
      continue;
    }
    const storyItems = itemsByStory.get(story.storyOptionId) ?? [];
    storyItems.push(item);
    itemsByStory.set(story.storyOptionId, storyItems);
  }
  const groups = [...stories]
    .sort((leftStory, rightStory) => leftStory.order - rightStory.order)
    .flatMap((story) => {
      const storyItems = itemsByStory.get(story.storyOptionId);
      if (!storyItems) return [];
      const orderedItems = preserveItemInputOrder
        ? storyItems
        : [...storyItems].sort(
            (left, right) =>
              (left.boardPosition ?? Number.MAX_SAFE_INTEGER) -
              (right.boardPosition ?? Number.MAX_SAFE_INTEGER),
          );
      return [{ story, items: orderedItems }];
    });
  const orderedUnknownStoryItems = preserveItemInputOrder
    ? unknownStoryItems
    : [...unknownStoryItems].sort(
        (left, right) =>
          (left.boardPosition ?? Number.MAX_SAFE_INTEGER) -
          (right.boardPosition ?? Number.MAX_SAFE_INTEGER),
      );
  return orderedUnknownStoryItems.length === 0
    ? groups
    : [...groups, { story: null, items: orderedUnknownStoryItems }];
};
export const buildItemTabList = ({
  tabName,
  project,
  stories,
  items,
  now,
  agentFilter,
}: {
  tabName: ItemTabName;
  project: Project;
  stories: Story[];
  items: ProjectItem[];
  now: Date;
  agentFilter: string | null;
}): ItemTabList => {
  const context = {
    assigneeLogin: project.assigneeLogin ?? '',
    workflowBlockerStoryName: project.workflowBlockerStoryName ?? null,
    stories,
    now,
  };
  const visible = restrictProjectItemsToVisibleAssignees(
    items,
    project.visibleAssigneeLogins ?? null,
  );
  const selectedByTab = selectProjectItemsForTab(
    tabMap[tabName],
    visible,
    context,
  );
  const selected = selectedByTab;
  const agents = new Map<string, number>();
  if (tabName === 'Awaiting Owner')
    selected.forEach((item) => {
      if (item.agent) agents.set(item.agent, (agents.get(item.agent) ?? 0) + 1);
    });
  const agentOptions = [...agents]
    .map(([name, count]) => ({ name, count }))
    .sort(
      (left, right) =>
        (project.agentOptions?.findIndex(
          (option) => option.name === left.name,
        ) ?? Number.MAX_SAFE_INTEGER) -
        (project.agentOptions?.findIndex(
          (option) => option.name === right.name,
        ) ?? Number.MAX_SAFE_INTEGER),
    );
  const selectedAgent =
    tabName === 'Awaiting Owner' && agentFilter && agents.has(agentFilter)
      ? agentFilter
      : null;
  const filtered = selectedAgent
    ? selected.filter((item) => item.agent === selectedAgent)
    : selected;
  const statusColor = (name: string | null) =>
    project.statusOptions
      ?.filter(
        (option) => !excluded[tabName].includes(option.name.toLowerCase()),
      )
      .find(
        (option) => option.name.toLowerCase() === (name ?? '').toLowerCase(),
      )
      ?.color.toUpperCase() ?? 'GRAY';
  const agentColor = (name: string | null) =>
    project.agentOptions
      ?.find((option) => option.name === name)
      ?.color.toUpperCase() ?? 'GRAY';
  const groups = arrangeItemTabItemsByStory(
    stories,
    filtered,
    tabName === 'Todo by human',
  ).map(({ story, items: groupItems }) => ({
    storyOptionId: story?.storyOptionId ?? null,
    storyName: story?.name ?? '(No story)',
    storyColor: story?.color.toUpperCase() ?? 'GRAY',
    rows: groupItems.map((item) => ({
      projectItemId: item.projectItemId,
      kind: item.kind,
      number: item.number,
      title: item.title,
      repositoryName: item.repositoryNameWithOwner ?? null,
      openedRelative: item.createdAt
        ? formatRelativeTime(item.createdAt, now)
        : null,
      openedFull: item.createdAt ? formatFullTimestamp(item.createdAt) : null,
      status: item.status ?? '',
      statusColor: statusColor(item.status),
      agent: item.agent,
      agentColor: agentColor(item.agent),
      nextActionDate: item.nextActionDate
        ? item.nextActionDate.toISOString().slice(0, 10)
        : null,
      nextActionHour: item.nextActionHour,
      dependedIssueUrls: item.dependedIssueUrls,
      executiveSummary:
        tabName === 'Awaiting Owner' && item.executiveSummary?.trim()
          ? item.executiveSummary
          : null,
    })),
  }));
  return {
    groups,
    agentOptions,
    selectedAgent,
    okAndAwaitingWorkspaceColor:
      tabName === 'Awaiting Owner'
        ? (findAwaitingWorkspaceStatusOption(
            project.statusOptions ?? null,
          )?.color.toUpperCase() ?? null)
        : null,
  };
};
