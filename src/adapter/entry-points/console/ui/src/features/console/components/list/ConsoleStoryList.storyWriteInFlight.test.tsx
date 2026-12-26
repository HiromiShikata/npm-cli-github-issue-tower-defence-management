import { fireEvent, render } from '@testing-library/react';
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
    const { getByRole, getAllByRole } = render(
      <ConsoleStoryList {...props} storyWriteInFlight={true} />,
    );

    expect(getByRole('button', { name: 'Sort by color' })).toBeDisabled();
    for (const button of getAllByRole('button', { name: 'Move up' })) {
      expect(button).toBeDisabled();
    }
    for (const button of getAllByRole('button', { name: 'Move down' })) {
      expect(button).toBeDisabled();
    }
    expect(getByRole('status')).toHaveTextContent('Saving…');
  });

  it('enables the controls and shows no pending state when no write is in flight', () => {
    const { getByRole, queryByText, getAllByRole } = render(
      <ConsoleStoryList {...props} />,
    );

    expect(getByRole('button', { name: 'Sort by color' })).toBeEnabled();
    expect(getAllByRole('button', { name: 'Move down' })[0]).toBeEnabled();
    expect(queryByText('Saving story change...')).toBeNull();
  });

  it('disables rename, delete, description, and add story controls during a write', () => {
    const { getByRole, getAllByRole } = render(
      <ConsoleStoryList {...props} storyWriteInFlight={true} />,
    );

    expect(getByRole('button', { name: 'Add story' })).toBeDisabled();
    fireEvent.click(getAllByRole('button', { name: 'More options' })[0]);
    for (const name of ['Rename', 'Delete story', 'Edit description']) {
      expect(getAllByRole('menuitem', { name })).toHaveLength(1);
      expect(getByRole('menuitem', { name })).toBeDisabled();
    }
  });

  it('enables rename, delete, description, and add story controls when idle', () => {
    const { getByRole, getAllByRole } = render(<ConsoleStoryList {...props} />);

    expect(getByRole('button', { name: 'Add story' })).toBeEnabled();
    fireEvent.click(getAllByRole('button', { name: 'More options' })[0]);
    expect(getByRole('menuitem', { name: 'Rename' })).toBeEnabled();
    expect(getByRole('menuitem', { name: 'Delete story' })).toBeEnabled();
    expect(getByRole('menuitem', { name: 'Edit description' })).toBeEnabled();
  });

  it('keeps toolbar children in place when a write starts', () => {
    const { getByRole, rerender } = render(
      <ConsoleStoryList {...props} storyWriteInFlight={false} />,
    );
    const toolbarGroup = getByRole('button', {
      name: 'Sort by color',
    }).parentElement;
    expect(toolbarGroup).not.toBeNull();
    const initialChildren = Array.from(toolbarGroup?.children ?? []);

    rerender(<ConsoleStoryList {...props} storyWriteInFlight={true} />);

    const updatedChildren = Array.from(toolbarGroup?.children ?? []);
    expect(updatedChildren).toHaveLength(initialChildren.length);
    initialChildren.forEach((child, index) => {
      expect(updatedChildren[index]).toBe(child);
    });
  });

  it('keeps toolbar children in place when a write ends', () => {
    const { getByRole, rerender } = render(
      <ConsoleStoryList {...props} storyWriteInFlight={true} />,
    );
    const toolbarGroup = getByRole('button', {
      name: 'Sort by color',
    }).parentElement;
    expect(toolbarGroup).not.toBeNull();
    const initialChildren = Array.from(toolbarGroup?.children ?? []);

    rerender(<ConsoleStoryList {...props} storyWriteInFlight={false} />);

    const updatedChildren = Array.from(toolbarGroup?.children ?? []);
    expect(updatedChildren).toHaveLength(initialChildren.length);
    initialChildren.forEach((child, index) => {
      expect(updatedChildren[index]).toBe(child);
    });
  });

  it('announces an in-flight write with a status', () => {
    const { getByRole } = render(
      <ConsoleStoryList {...props} storyWriteInFlight={true} />,
    );

    expect(getByRole('status')).toBeInTheDocument();
  });
});
