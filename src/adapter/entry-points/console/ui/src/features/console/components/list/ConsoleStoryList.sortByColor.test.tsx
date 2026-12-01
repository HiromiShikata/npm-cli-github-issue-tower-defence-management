import { fireEvent, render, waitFor } from '@testing-library/react';
import { ConsoleStoryList } from './ConsoleStoryList';

const props = {
  stories: [],
  isLoading: false,
  error: null,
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

describe('ConsoleStoryList sort by color', () => {
  it('renders the button in the toolbar and calls the handler', () => {
    const onSortStoriesByColor = jest.fn().mockResolvedValue(undefined);
    const { getByRole } = render(
      <ConsoleStoryList
        {...props}
        onSortStoriesByColor={onSortStoriesByColor}
      />,
    );
    fireEvent.click(getByRole('button', { name: 'Sort by color' }));
    expect(onSortStoriesByColor).toHaveBeenCalledTimes(1);
  });

  it('shows a rejected operation error', async () => {
    const onSortStoriesByColor = jest
      .fn()
      .mockRejectedValue(new Error('Sorting failed'));
    const { getByRole } = render(
      <ConsoleStoryList
        {...props}
        onSortStoriesByColor={onSortStoriesByColor}
      />,
    );
    fireEvent.click(getByRole('button', { name: 'Sort by color' }));
    await waitFor(() =>
      expect(getByRole('alert')).toHaveTextContent('Sorting failed'),
    );
  });
});
