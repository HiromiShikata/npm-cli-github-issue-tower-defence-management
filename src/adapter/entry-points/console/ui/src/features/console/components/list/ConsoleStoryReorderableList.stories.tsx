import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ConsoleStoryEntry } from '../../logic/types';
import { ConsoleStoryReorderableList } from './ConsoleStoryReorderableList';

const stories: ConsoleStoryEntry[] = [
  {
    storyName: 'Release preparation',
    storyOptionId: 'release-preparation',
    color: 'BLUE',
    description: 'Prepare the next release.',
    openItemCount: 128,
    storyViewUrl: null,
    items: [],
  },
  {
    storyName: 'Customer onboarding',
    storyOptionId: 'customer-onboarding',
    color: 'GREEN',
    description: 'Coordinate onboarding work.',
    openItemCount: 47,
    storyViewUrl: null,
    items: [],
  },
  {
    storyName: 'Platform maintenance',
    storyOptionId: 'platform-maintenance',
    color: 'PURPLE',
    description: 'Track platform maintenance.',
    openItemCount: 16,
    storyViewUrl: null,
    items: [],
  },
];

const meta = {
  title: 'Console/Components/ConsoleStoryReorderableList',
  component: ConsoleStoryReorderableList,
  args: {
    stories,
    isLoading: false,
    error: null,
    hideArchived: true,
    showDone: false,
    onCreateIssue: async () => undefined,
    onAddStory: async () => undefined,
    onSelectColor: () => undefined,
    onToggleHideArchived: () => undefined,
    hideTriggered: false,
    hideEmptyStories: false,
    onToggleHideTriggered: () => undefined,
    onToggleHideEmptyStories: () => undefined,
    onReorderStory: async () => undefined,
    onSortStoriesByColor: async () => undefined,
    onDeleteStory: async () => undefined,
    onRenameStory: async () => undefined,
    onUpdateDescription: async () => undefined,
    optimisticColors: {},
    colorChangeInFlight: null,
    colorErrors: {},
    onOpenItem: () => undefined,
    agentOptions: [],
    statusFieldOptions: [],
    hiddenRowFields: [],
    onToggleRowField: () => undefined,
    taskActions: {
      onSetStory: async () => undefined,
      onSetAgent: async () => undefined,
      onSetStatus: async () => undefined,
      onSetDependedIssueUrl: async () => undefined,
      onSetNextActionDate: async () => undefined,
      onSetNextActionHour: async () => undefined,
    },
  },
} satisfies Meta<typeof ConsoleStoryReorderableList>;

export default meta;

type Story = StoryObj<typeof meta>;

export const WithStories: Story = {};
