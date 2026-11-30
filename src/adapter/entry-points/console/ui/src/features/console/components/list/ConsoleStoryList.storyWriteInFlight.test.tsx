import { render } from '@testing-library/react';
import type { ConsoleStoryEntry } from '../../logic/types';
import { ConsoleStoryList } from './ConsoleStoryList';

const storyEntries: ConsoleStoryEntry[] = [
  {
    storyName: 'TDPM Console port',
    storyOptionId: '1491051e',
    color: 'BLUE',
    description: '',
    openItemCount: 12,
    storyViewUrl: null,
    items: [],
  },
  {
    storyName: 'Move to Okinawa',
    storyOptionId: '564803ee',
    color: 'PURPLE',
    description: '',
    openItemCount: 0,
    storyViewUrl: null,
    items: [],
  },
];

const props = {
  stories: storyEntries,
  isLoading: false,
  error: null,
  showArchived: false,
  showDone: false,
  onCreateIssue: () => Promise.resolve(),
  onAddStory: () => Promise.resolve(),
  onSelectColor: () => undefined,
  onToggleArchived: () => undefined,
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
  agentOptions: [],
  statusFieldOptions: [],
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
};

describe('ConsoleStoryList while a story write is in flight', () => {
  it('disables the sort and move controls and shows a pending state', () => {
    const { getByRole, getAllByRole, getByText } = render(
      <ConsoleStoryList {...props} storyWriteInFlight={true} />,
    );

    expect(getByRole('button', { name: 'Sort by color' })).toBeDisabled();
    for (const button of getAllByRole('button', { name: 'Move up' })) {
      expect(button).toBeDisabled();
    }
    for (const button of getAllByRole('button', { name: 'Move down' })) {
      expect(button).toBeDisabled();
    }
    expect(getByText('Saving story change...')).toBeInTheDocument();
  });

  it('enables the controls and shows no pending state when no write is in flight', () => {
    const { getByRole, queryByText, getAllByRole } = render(
      <ConsoleStoryList {...props} />,
    );

    expect(getByRole('button', { name: 'Sort by color' })).toBeEnabled();
    expect(getAllByRole('button', { name: 'Move down' })[0]).toBeEnabled();
    expect(queryByText('Saving story change...')).toBeNull();
  });
});
