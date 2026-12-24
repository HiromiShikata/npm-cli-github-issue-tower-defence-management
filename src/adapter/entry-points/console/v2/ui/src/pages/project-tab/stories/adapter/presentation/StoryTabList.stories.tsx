import type { Meta, StoryObj } from '@storybook/react-vite';
import { StoryTabList } from './StoryTabList';

const meta = {
  title: 'Project tab/Stories/StoryTabList',
  component: StoryTabList,
} satisfies Meta<typeof StoryTabList>;
export default meta;
type Story = StoryObj<typeof meta>;

const rows = [
  {
    storyOptionId: 'story-a',
    name: 'Workflow blocker',
    color: 'RED',
    description: 'Items waiting for a fix',
    badgeCount: 2,
    isSearchExpanded: false,
    items: [
      {
        projectItemId: 'item-1',
        kind: 'Issue' as const,
        number: 101,
        title: 'Fix the blocked preparation',
        status: 'In Progress',
        storyOptionId: 'story-a',
        agent: null,
        nextActionDate: null,
        nextActionHour: null,
        updatedAt: new Date('2026-12-24T00:00:00Z'),
        isClosed: false,
        assigneeLogins: [],
        dependedIssueUrls: [],
        statusLabelTargetStatus: null,
        hasStatusLabelMismatch: false,
      },
      {
        projectItemId: 'item-2',
        kind: 'PullRequest' as const,
        number: 102,
        title: 'Retry the failed merge',
        status: 'Awaiting Owner',
        storyOptionId: 'story-a',
        agent: null,
        nextActionDate: null,
        nextActionHour: null,
        updatedAt: new Date('2026-12-24T00:00:00Z'),
        isClosed: false,
        assigneeLogins: [],
        dependedIssueUrls: [],
        statusLabelTargetStatus: null,
        hasStatusLabelMismatch: false,
      },
    ],
  },
  {
    storyOptionId: 'story-b',
    name: 'Regular work',
    color: 'BLUE',
    description: '',
    badgeCount: 0,
    isSearchExpanded: false,
    items: [],
  },
];

const summary = {
  visibleStoryCount: 2,
  totalStoryCount: 3,
  visibleTaskCount: 2,
  totalTaskCount: 3,
};

export const Default: Story = {
  args: {
    rows,
    summary,
    expandedStoryIds: [],
    onToggleStory: () => undefined,
  },
};

export const Expanded: Story = {
  args: {
    rows,
    summary,
    expandedStoryIds: ['story-a'],
    onToggleStory: () => undefined,
  },
};

export const Empty: Story = {
  args: {
    rows: [],
    summary: {
      visibleStoryCount: 0,
      totalStoryCount: 0,
      visibleTaskCount: 0,
      totalTaskCount: 0,
    },
    expandedStoryIds: [],
    onToggleStory: () => undefined,
  },
};
