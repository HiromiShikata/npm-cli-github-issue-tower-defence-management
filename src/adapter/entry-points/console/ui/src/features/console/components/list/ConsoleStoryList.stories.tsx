import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { userEvent, within } from 'storybook/test';
import type { ConsoleListItem, ConsoleStoryEntry } from '../../logic/types';
import { ConsoleStoryList } from './ConsoleStoryList';

const sampleItems = [
  {
    number: 101,
    title: 'Set up CI pipeline',
    url: 'https://github.com/HiromiShikata/test-secretary-repo/issues/101',
    repo: 'HiromiShikata/test-secretary-repo',
    nameWithOwner: 'HiromiShikata/test-secretary-repo',
    projectItemId: 'PVTI_lAHOAGJHa84AFWnrzgSb101',
    itemId: 'PVTI_lAHOAGJHa84AFWnrzgSb101',
    isPr: false,
    story: 'TDPM Console port',
    status: 'Awaiting Owner',
    agent: 'developer',
    nextActionDate: '2026-09-10',
    nextActionHour: 10,
    dependedIssueUrls: [
      'https://github.com/HiromiShikata/test-secretary-repo/issues/55',
    ],
    labels: [],
    createdAt: '2026-08-01T08:00:00.000Z',
    relatedOpenPullRequestUrls: [],
  },
  {
    number: 102,
    title: 'Write release notes',
    url: 'https://github.com/HiromiShikata/test-secretary-repo/issues/102',
    repo: 'HiromiShikata/test-secretary-repo',
    nameWithOwner: 'HiromiShikata/test-secretary-repo',
    projectItemId: 'PVTI_lAHOAGJHa84AFWnrzgSb102',
    itemId: 'PVTI_lAHOAGJHa84AFWnrzgSb102',
    isPr: false,
    story: 'TDPM Console port',
    status: 'Awaiting Owner',
    agent: null,
    nextActionDate: null,
    nextActionHour: null,
    dependedIssueUrls: [],
    labels: [],
    createdAt: '2026-08-02T08:00:00.000Z',
    relatedOpenPullRequestUrls: [],
  },
];

const storiesWithoutUrl = [
  {
    storyName: 'TDPM Console port',
    storyOptionId: '1491051e',
    color: 'BLUE' as const,
    description: 'Rebuild the TDPM console UI with new story tab features.',
    openItemCount: 12,
    storyViewUrl: null,
    items: sampleItems,
  },
  {
    storyName: 'Publish product documentation site',
    storyOptionId: 'f7cd5cbc',
    color: 'GREEN' as const,
    description: '',
    openItemCount: 3,
    storyViewUrl: null,
    items: [],
  },
  {
    storyName: 'Move to Okinawa',
    storyOptionId: '564803ee',
    color: 'PURPLE' as const,
    description: 'Personal relocation project.',
    openItemCount: 0,
    storyViewUrl: null,
    items: [],
  },
  {
    storyName: 'regular / regular payment invoice tax',
    storyOptionId: 'd7cdcb61',
    color: 'YELLOW' as const,
    description: '',
    openItemCount: 7,
    storyViewUrl: null,
    items: [],
  },
  {
    storyName: 'regular / WORKFLOW BLOCKER',
    storyOptionId: 'e35b3da2',
    color: 'RED' as const,
    description: '',
    openItemCount: 2,
    storyViewUrl: null,
    items: [],
  },
];

const storiesWithArchived = [
  ...storiesWithoutUrl,
  {
    storyName: 'regular / NO STORY; SET STORY FIELD',
    storyOptionId: '28415d6c',
    color: 'GRAY' as const,
    description: '',
    openItemCount: 5,
    storyViewUrl: null,
    items: [],
  },
];

const completedStoryEntry = {
  storyName: 'Ship v1 release',
  storyOptionId: 'a3f91c02',
  color: 'BLUE' as const,
  description: '',
  openItemCount: 1,
  storyViewUrl: null,
  items: [
    {
      number: 201,
      title: 'Finalize release notes',
      url: 'https://github.com/HiromiShikata/test-secretary-repo/issues/201',
      repo: 'HiromiShikata/test-secretary-repo',
      nameWithOwner: 'HiromiShikata/test-secretary-repo',
      projectItemId: 'PVTI_lAHOAGJHa84AFWnrzgSb201',
      itemId: 'PVTI_lAHOAGJHa84AFWnrzgSb201',
      isPr: false,
      story: 'Ship v1 release',
      status: 'Done',
      agent: null,
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
      labels: [],
      createdAt: '2026-05-01T08:00:00.000Z',
      relatedOpenPullRequestUrls: [],
    },
  ],
};

const storiesWithArchivedAndDone = [
  ...storiesWithArchived,
  completedStoryEntry,
];

const taskActionOptions = [
  { id: 'agent-developer', name: 'developer', color: 'BLUE' as const },
  { id: 'agent-chore', name: 'chore', color: 'GRAY' as const },
];

const statusFieldOptionNames = ['Todo by human', 'In Progress', 'Done'];

const statusFieldOptions = statusFieldOptionNames.map((name, index) => ({
  id: `status-option-${index}`,
  name,
  color: 'GRAY' as const,
}));

const reactivationPendingNow = Date.parse('2026-12-13T10:30:00.000Z');
const reactivationPendingStories: ConsoleStoryEntry[] = [
  {
    storyName: 'Reactivation trigger examples',
    storyOptionId: 'reactivation-trigger-examples',
    color: 'BLUE',
    description: '',
    openItemCount: 3,
    storyViewUrl: null,
    items: [
      {
        number: 401,
        title: 'Wait for the next action hour',
        url: 'https://github.com/HiromiShikata/test-secretary-repo/issues/401',
        repo: 'HiromiShikata/test-secretary-repo',
        nameWithOwner: 'HiromiShikata/test-secretary-repo',
        projectItemId: 'PVTI_lAHOAGJHa84AFWnrzgSb401',
        itemId: 'PVTI_lAHOAGJHa84AFWnrzgSb401',
        isPr: false,
        story: 'Reactivation trigger examples',
        status: 'Awaiting Workspace',
        agent: 'developer',
        nextActionDate: new Date('2026-12-13T00:00:00.000Z').toISOString(),
        nextActionHour: 11,
        dependedIssueUrls: [],
        labels: [],
        createdAt: new Date('2026-12-01T08:00:00.000Z').toISOString(),
        relatedOpenPullRequestUrls: [],
      },
      {
        number: 402,
        title: 'No reactivation trigger',
        url: 'https://github.com/HiromiShikata/test-secretary-repo/issues/402',
        repo: 'HiromiShikata/test-secretary-repo',
        nameWithOwner: 'HiromiShikata/test-secretary-repo',
        projectItemId: 'PVTI_lAHOAGJHa84AFWnrzgSb402',
        itemId: 'PVTI_lAHOAGJHa84AFWnrzgSb402',
        isPr: false,
        story: 'Reactivation trigger examples',
        status: 'Todo by human',
        agent: null,
        nextActionDate: null,
        nextActionHour: null,
        dependedIssueUrls: [],
        labels: [],
        createdAt: new Date('2026-12-02T08:00:00.000Z').toISOString(),
        relatedOpenPullRequestUrls: [],
      },
      {
        number: 403,
        title: 'Past reactivation date',
        url: 'https://github.com/HiromiShikata/test-secretary-repo/issues/403',
        repo: 'HiromiShikata/test-secretary-repo',
        nameWithOwner: 'HiromiShikata/test-secretary-repo',
        projectItemId: 'PVTI_lAHOAGJHa84AFWnrzgSb403',
        itemId: 'PVTI_lAHOAGJHa84AFWnrzgSb403',
        isPr: false,
        story: 'Reactivation trigger examples',
        status: 'Todo by human',
        agent: null,
        nextActionDate: new Date('2026-12-12T00:00:00.000Z').toISOString(),
        nextActionHour: null,
        dependedIssueUrls: [],
        labels: [],
        createdAt: new Date('2026-12-03T08:00:00.000Z').toISOString(),
        relatedOpenPullRequestUrls: [],
      },
    ],
  },
];

const productionScaleStoryColors = [
  'BLUE',
  'GREEN',
  'PURPLE',
  'YELLOW',
  'RED',
  'ORANGE',
  'GRAY',
] as const;

const productionScaleStatuses = [
  'Todo by human',
  'In Progress',
  'Awaiting Owner',
  'Awaiting Workspace',
  'Done',
] as const;

const productionScaleTaskTitle = (taskNumber: number): string => {
  const titleVariants = [
    `Invented task ${taskNumber} checks the expanded story row layout`,
    `Invented task ${taskNumber} の検索結果を一覧レイアウトで確認する`,
    `Invented task ${taskNumber} validates search filtering across dense console rows`,
    `Invented task ${taskNumber} の担当者変更と次回アクション表示を確認する`,
    `Invented task ${taskNumber} keeps production-scale story details readable during review`,
    `Invented task ${taskNumber} の関連タスクとステータス表示を検証する`,
  ];
  return titleVariants[(taskNumber - 1) % titleVariants.length];
};

const productionScaleStories: ConsoleStoryEntry[] = Array.from(
  { length: 65 },
  (_, storyIndex) => {
    const storyNumber = storyIndex + 1;
    const itemCount = storyNumber <= 23 ? 14 : 13;
    const storyName = `Invented story ${String(storyNumber).padStart(2, '0')} for layout check`;
    const firstTaskNumber = storyIndex * 13 + Math.min(storyIndex, 23) + 1;

    return {
      storyName,
      storyOptionId: `production-scale-story-${storyNumber}`,
      color:
        productionScaleStoryColors[
          storyIndex % productionScaleStoryColors.length
        ],
      description: '',
      openItemCount: itemCount,
      storyViewUrl: null,
      items: Array.from({ length: itemCount }, (_, itemIndex) => {
        const taskNumber = firstTaskNumber + itemIndex;
        return {
          number: 5000 + taskNumber,
          title: productionScaleTaskTitle(taskNumber),
          url: `https://github.com/HiromiShikata/test-secretary-repo/issues/${5000 + taskNumber}`,
          repo: 'HiromiShikata/test-secretary-repo',
          nameWithOwner: 'HiromiShikata/test-secretary-repo',
          projectItemId: `PVTI_production_scale_${taskNumber}`,
          itemId: `PVTI_production_scale_${taskNumber}`,
          isPr: false,
          story: storyName,
          status:
            productionScaleStatuses[
              storyIndex % productionScaleStatuses.length
            ],
          agent: null,
          nextActionDate: null,
          nextActionHour: null,
          dependedIssueUrls: [],
          labels: [],
          createdAt: '2026-12-01T08:00:00.000Z',
          relatedOpenPullRequestUrls: [],
        };
      }),
    };
  },
);

const meta: Meta<typeof ConsoleStoryList> = {
  title: 'Console/ConsoleStoryList',
  component: ConsoleStoryList,
  args: {
    searchQuery: '',
    onSearchQueryChange: () => undefined,
    hideArchived: true,
    showDone: false,
    onCreateIssue: () => Promise.resolve(),
    onAddStory: () => Promise.resolve(),
    onSelectColor: () => undefined,
    onToggleHideArchived: () => undefined,
    hideTriggered: false,
    hideEmptyStories: false,
    onToggleHideTriggered: () => undefined,
    onToggleHideEmptyStories: () => undefined,
    onReorderStory: () => Promise.resolve(),
    onSortStoriesByColor: () => Promise.resolve(),
    onDeleteStory: () => Promise.resolve(),
    onRenameStory: () => Promise.resolve(),
    onUpdateDescription: () => Promise.resolve(),
    optimisticColors: {},
    colorChangeInFlight: null,
    colorErrors: {},
    onOpenItem: () => undefined,
    agentOptions: taskActionOptions,
    statusFieldOptions,
    hiddenRowFields: [],
    onToggleRowField: () => undefined,
    taskActions: {
      onSetStory: () => Promise.resolve(),
      onSetAgent: () => Promise.resolve(),
      onSetStatus: () => Promise.resolve(),
      onSetDependedIssueUrl: () => Promise.resolve(),
      onSetNextActionDate: () => Promise.resolve(),
      onSetNextActionHour: () => Promise.resolve(),
    },
  },
};

export default meta;

type Story = StoryObj<typeof ConsoleStoryList>;

export const WithStories: Story = {
  args: {
    stories: storiesWithoutUrl,
    isLoading: false,
    error: null,
  },
};

export const SearchByTaskTitle: Story = {
  args: {
    stories: storiesWithoutUrl,
    isLoading: false,
    error: null,
    searchQuery: 'release',
  },
};

export const ProductionScaleWithoutSearch: Story = {
  args: {
    stories: productionScaleStories,
    isLoading: false,
    error: null,
  },
};

export const ProductionScaleWithSearch: Story = {
  args: {
    stories: productionScaleStories,
    isLoading: false,
    error: null,
  },
  render: (args) => {
    const [searchQuery, setSearchQuery] = useState('Invented task 1');
    return (
      <ConsoleStoryList
        {...args}
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
      />
    );
  },
};

export const ReactivationPendingRow: Story = {
  args: {
    stories: reactivationPendingStories,
    isLoading: false,
    error: null,
    now: reactivationPendingNow,
  },
};

export const WithStoriesLinked: Story = {
  args: {
    stories: storiesWithoutUrl,
    isLoading: false,
    error: null,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const [firstStoryBadge] = canvas.getAllByRole('button', {
      name: 'TDPM Console port',
    });
    await userEvent.click(firstStoryBadge);
  },
};

export const Loading: Story = {
  args: {
    stories: [],
    isLoading: true,
    error: null,
  },
};

export const Empty: Story = {
  args: {
    stories: [],
    isLoading: false,
    error: null,
  },
};

export const ErrorState: Story = {
  args: {
    stories: [],
    isLoading: false,
    error: 'HTTP 404',
  },
};

export const VisibilityControlsBothHidden: Story = {
  args: {
    stories: storiesWithArchivedAndDone,
    isLoading: false,
    error: null,
    hideArchived: true,
    showDone: false,
  },
};

export const VisibilityControlsArchivedShown: Story = {
  args: {
    stories: storiesWithArchivedAndDone,
    isLoading: false,
    error: null,
    hideArchived: false,
    showDone: false,
  },
};

export const VisibilityControlsDoneShown: Story = {
  args: {
    stories: storiesWithArchivedAndDone,
    isLoading: false,
    error: null,
    hideArchived: true,
    showDone: true,
  },
};

export const VisibilityControlsBothShown: Story = {
  args: {
    stories: storiesWithArchivedAndDone,
    isLoading: false,
    error: null,
    hideArchived: false,
    showDone: true,
  },
};

export const VisibilityControlsDoneHiddenWithAwaitingWorkspaceOnlyStory: Story =
  {
    args: {
      stories: [
        ...storiesWithoutUrl,
        {
          storyName: 'Automate console deployment',
          storyOptionId: 'b62e4d17',
          color: 'ORANGE' as const,
          description: 'Deploy the TDPM console from GitHub Actions.',
          openItemCount: 1,
          storyViewUrl: null,
          items: [
            {
              number: 301,
              title: 'Add console deploy workflow',
              url: 'https://github.com/HiromiShikata/test-secretary-repo/issues/301',
              repo: 'HiromiShikata/test-secretary-repo',
              nameWithOwner: 'HiromiShikata/test-secretary-repo',
              projectItemId: 'PVTI_lAHOAGJHa84AFWnrzgSb301',
              itemId: 'PVTI_lAHOAGJHa84AFWnrzgSb301',
              isPr: false,
              story: 'Automate console deployment',
              status: 'Awaiting Workspace',
              agent: 'developer',
              nextActionDate: null,
              nextActionHour: null,
              dependedIssueUrls: [],
              labels: [],
              createdAt: '2026-09-15T08:00:00.000Z',
              relatedOpenPullRequestUrls: [],
            },
          ],
        },
      ],
      isLoading: false,
      error: null,
      hideArchived: true,
      showDone: false,
    },
  };

export const OverflowMenuOpen: Story = {
  args: {
    stories: storiesWithoutUrl,
    isLoading: false,
    error: null,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const [firstOverflowBtn] = canvas.getAllByRole('button', {
      name: 'More options',
    });
    await userEvent.click(firstOverflowBtn);
  },
};

export const TasksExpanded: Story = {
  args: {
    stories: storiesWithoutUrl,
    isLoading: false,
    error: null,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const [firstChevron] = canvas.getAllByRole('button', {
      name: 'Show tasks',
    });
    await userEvent.click(firstChevron);
  },
};

export const TasksExpandedWithDoneRowsHidden: Story = {
  args: {
    stories: [
      {
        storyName: 'Stories tab task visibility',
        storyOptionId: '6e0b5f3a',
        color: 'BLUE' as const,
        description: 'Keep Stories tab task rows in step with the Done switch.',
        openItemCount: 2,
        storyViewUrl: null,
        items: [
          {
            number: 3660,
            title: 'Hide Done task rows while the Done switch is off',
            url: 'https://github.com/demo/repo/issues/3660',
            repo: 'demo/repo',
            nameWithOwner: 'demo/repo',
            projectItemId: 'PVTI_lAHOAGJHa84AFWnrzgSb3660',
            itemId: 'PVTI_lAHOAGJHa84AFWnrzgSb3660',
            isPr: false,
            story: 'Stories tab task visibility',
            status: 'Done',
            agent: 'developer',
            nextActionDate: null,
            nextActionHour: null,
            dependedIssueUrls: [],
            labels: [],
            createdAt: '2026-10-20T08:00:00.000Z',
            relatedOpenPullRequestUrls: [],
          },
          {
            number: 3661,
            title: 'Keep stories visible whatever their task statuses are',
            url: 'https://github.com/demo/repo/issues/3661',
            repo: 'demo/repo',
            nameWithOwner: 'demo/repo',
            projectItemId: 'PVTI_lAHOAGJHa84AFWnrzgSb3661',
            itemId: 'PVTI_lAHOAGJHa84AFWnrzgSb3661',
            isPr: false,
            story: 'Stories tab task visibility',
            status: 'In Progress',
            agent: 'developer',
            nextActionDate: '2026-10-31',
            nextActionHour: 9,
            dependedIssueUrls: ['https://github.com/demo/repo/issues/3660'],
            labels: [],
            createdAt: '2026-10-21T08:00:00.000Z',
            relatedOpenPullRequestUrls: [],
          },
          {
            number: 3662,
            title: 'Review Stories tab screenshots built from fixture data',
            url: 'https://github.com/demo/repo/issues/3662',
            repo: 'demo/repo',
            nameWithOwner: 'demo/repo',
            projectItemId: 'PVTI_lAHOAGJHa84AFWnrzgSb3662',
            itemId: 'PVTI_lAHOAGJHa84AFWnrzgSb3662',
            isPr: false,
            story: 'Stories tab task visibility',
            status: 'Todo by human',
            agent: null,
            nextActionDate: null,
            nextActionHour: null,
            dependedIssueUrls: [],
            labels: [],
            createdAt: '2026-10-22T08:00:00.000Z',
            relatedOpenPullRequestUrls: [],
          },
        ],
      },
    ],
    isLoading: false,
    error: null,
    hideArchived: true,
    showDone: false,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const [firstChevron] = canvas.getAllByRole('button', {
      name: 'Show tasks',
    });
    await userEvent.click(firstChevron);
  },
};

const statusFilterOptionNames = ['Unread', 'In Tmux by agent', 'Done'];

const statusFilterTaskItem = (
  number: number,
  title: string,
  status: string,
) => ({
  number,
  title,
  url: `https://github.com/demo/repo/issues/${number}`,
  repo: 'demo/repo',
  nameWithOwner: 'demo/repo',
  projectItemId: `PVTI_status_filter_${number}`,
  itemId: `PVTI_status_filter_${number}`,
  isPr: false,
  story: 'Status filter',
  status,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-10-22T08:00:00.000Z',
  relatedOpenPullRequestUrls: [],
});

const statusFilterStories = [
  {
    storyName: 'Status filter alpha',
    storyOptionId: 'sf-alpha',
    color: 'BLUE' as const,
    description: '',
    openItemCount: 2,
    storyViewUrl: null,
    items: [
      statusFilterTaskItem(4001, 'Unread task', 'Unread'),
      statusFilterTaskItem(4002, 'Finished task', 'Done'),
    ],
  },
  {
    storyName: 'Status filter beta',
    storyOptionId: 'sf-beta',
    color: 'BLUE' as const,
    description: '',
    openItemCount: 1,
    storyViewUrl: null,
    items: [statusFilterTaskItem(4003, 'Running task', 'In Tmux by agent')],
  },
  {
    storyName: 'Status filter gamma',
    storyOptionId: 'sf-gamma',
    color: 'BLUE' as const,
    description: '',
    openItemCount: 0,
    storyViewUrl: null,
    items: [],
  },
];

export const StatusFilterNoSelection: Story = {
  args: {
    stories: statusFilterStories,
    isLoading: false,
    error: null,
    statusOptionNames: statusFilterOptionNames,
    selectedStatuses: [],
    onToggleStatus: () => undefined,
    onClearStatuses: () => undefined,
  },
};

export const StatusFilterMultipleSelected: Story = {
  args: {
    stories: statusFilterStories,
    isLoading: false,
    error: null,
    statusOptionNames: statusFilterOptionNames,
    selectedStatuses: ['Unread', 'In Tmux by agent'],
    onToggleStatus: () => undefined,
    onClearStatuses: () => undefined,
  },
};

export const StatusFilterDoneSelectedWithDoneToggleOff: Story = {
  args: {
    stories: statusFilterStories,
    isLoading: false,
    error: null,
    showDone: false,
    statusOptionNames: statusFilterOptionNames,
    selectedStatuses: ['Done'],
    onToggleStatus: () => undefined,
    onClearStatuses: () => undefined,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const [firstChevron] = canvas.getAllByRole('button', {
      name: 'Show tasks',
    });
    await userEvent.click(firstChevron);
  },
};

export const StatusFilterRowCountsFollowSelection: Story = {
  args: {
    stories: statusFilterStories,
    isLoading: false,
    error: null,
    statusOptionNames: statusFilterOptionNames,
    selectedStatuses: ['Unread'],
    onToggleStatus: () => undefined,
    onClearStatuses: () => undefined,
  },
};

export const TasksExpandedWithRowFieldsHidden: Story = {
  args: {
    stories: storiesWithoutUrl,
    isLoading: false,
    error: null,
    hiddenRowFields: ['nextActionDate', 'agent'],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const [firstChevron] = canvas.getAllByRole('button', {
      name: 'Show tasks',
    });
    await userEvent.click(firstChevron);
  },
};

const hideToggleItem = (
  number: number,
  overrides: Partial<ConsoleListItem>,
): ConsoleListItem => ({
  number,
  title: `Task ${number}`,
  url: `https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/${number}`,
  repo: 'HiromiShikata/npm-cli-github-issue-tower-defence-management',
  nameWithOwner: 'HiromiShikata/npm-cli-github-issue-tower-defence-management',
  projectItemId: `PVTI_hideToggle${number}`,
  itemId: `PVTI_hideToggle${number}`,
  isPr: false,
  story: 'Office relocation',
  status: 'Preparation',
  agent: 'developer',
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-09-01T00:00:00.000Z',
  relatedOpenPullRequestUrls: [],
  ...overrides,
});

const hideToggleStories: ConsoleStoryEntry[] = [
  {
    storyName: 'Office relocation',
    storyOptionId: 'office-relocation',
    color: 'BLUE',
    description: '',
    openItemCount: 3,
    storyViewUrl: null,
    items: [
      hideToggleItem(201, {
        title: 'Compare moving quotes from two vendors',
      }),
      hideToggleItem(202, {
        title: 'Confirm electricity contract start date',
        status: 'Awaiting Owner',
        nextActionDate: '2026-11-20',
        nextActionHour: 10,
      }),
      hideToggleItem(203, {
        title: 'Draft floor plan for the new desk layout',
      }),
      hideToggleItem(204, {
        title: 'Archive the old office internet order form',
        status: 'Done',
      }),
    ],
  },
  {
    storyName: 'Invoice automation',
    storyOptionId: 'invoice-automation',
    color: 'PURPLE',
    description: '',
    openItemCount: 2,
    storyViewUrl: null,
    items: [
      hideToggleItem(205, {
        title: 'Wait for the accounting firm to confirm the invoice format',
        status: 'Awaiting Owner',
        dependedIssueUrls: [
          'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/900',
        ],
      }),
      hideToggleItem(206, {
        title: 'Map client tax codes to the export template',
      }),
    ],
  },
  {
    storyName: 'Quarterly planning',
    storyOptionId: 'quarterly-planning',
    color: 'GREEN',
    description: '',
    openItemCount: 0,
    storyViewUrl: null,
    items: [],
  },
];

const hideToggleBaseArgs = {
  stories: hideToggleStories,
  isLoading: false,
  error: null,
  hideArchived: true,
  showDone: false,
};

export const HideToggleBothOff: Story = {
  args: {
    ...hideToggleBaseArgs,
    hideTriggered: false,
    hideEmptyStories: false,
  },
};

export const HideToggleBothOn: Story = {
  args: {
    ...hideToggleBaseArgs,
    hideTriggered: true,
    hideEmptyStories: true,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const [firstChevron] = canvas.getAllByRole('button', {
      name: 'Show tasks',
    });
    await userEvent.click(firstChevron);
  },
};

export const HideTriggeredOnly: Story = {
  args: {
    ...hideToggleBaseArgs,
    hideTriggered: true,
    hideEmptyStories: false,
  },
};

export const HideEmptyOnly: Story = {
  args: {
    ...hideToggleBaseArgs,
    hideTriggered: false,
    hideEmptyStories: true,
  },
};
