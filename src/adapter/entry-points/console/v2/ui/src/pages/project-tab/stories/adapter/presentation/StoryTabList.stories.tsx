import type { Meta, StoryObj } from '@storybook/react-vite';
import { StoryTabList, StoryTabRowView, StoryTabSummary } from './StoryTabList';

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
    description:
      'Coordinates the release checklist, review queue, and deployment follow-up work',
    badgeCount: 2,
    isSearchExpanded: false,
    items: [
      {
        projectItemId: 'item-1',
        kind: 'Issue' as const,
        number: 101,
        title: 'Serve the committed console UI bundle from serveConsole',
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
        title:
          'Auto-advance to the next non-empty console tab when one empties',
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
    description: 'Routine workflow improvements and maintenance tasks',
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

export const Summary: StoryObj<typeof StoryTabSummary> = {
  render: (args) => <StoryTabSummary {...args} />,
  args: { summary },
};

export const RowView: StoryObj<typeof StoryTabRowView> = {
  render: (args) => <StoryTabRowView {...args} />,
  args: {
    row: rows[0],
    isExpanded: true,
    onToggle: () => undefined,
  },
};
