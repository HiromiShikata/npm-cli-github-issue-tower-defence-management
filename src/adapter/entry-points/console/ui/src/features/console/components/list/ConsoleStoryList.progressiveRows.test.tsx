import { fireEvent, render, waitFor } from '@testing-library/react';
import type { ConsoleStoryEntry } from '../../logic/types';
import {
  ConsoleStoryList,
  type ConsoleStoryListProps,
} from './ConsoleStoryList';

const makeStories = (count: number): ConsoleStoryEntry[] =>
  Array.from({ length: count }, (_, index) => ({
    storyName: `Story ${index + 1}`,
    storyOptionId: `story-option-${index + 1}`,
    color: 'BLUE',
    description: '',
    openItemCount: 1,
    storyViewUrl: null,
    items: [],
  }));

const createProps = (
  stories: ConsoleStoryEntry[],
  isLoading = false,
): ConsoleStoryListProps => ({
  stories,
  isLoading,
  error: null,
  hideArchived: true,
  showDone: true,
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
  statusOptionNames: [],
  onToggleStatus: () => undefined,
  onClearStatuses: () => undefined,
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
});

const getStoryNames = (container: HTMLElement): string[] =>
  Array.from(
    container.querySelectorAll<HTMLElement>('li.console-story-list-row'),
  ).map((row) => row.querySelector('.console-storytag')?.textContent ?? '');

describe('ConsoleStoryList progressive rows', () => {
  it('renders the first 12 story rows before progressively rendering the rest in order', async () => {
    const stories = makeStories(30);
    const { container } = render(
      <ConsoleStoryList {...createProps(stories)} />,
    );

    expect(getStoryNames(container)).toEqual(
      stories.slice(0, 12).map((story) => story.storyName),
    );

    await waitFor(() => {
      expect(getStoryNames(container)).toEqual(
        stories.map((story) => story.storyName),
      );
    });
  });

  it('does not apply content visibility to story rows', async () => {
    const stories = makeStories(30);
    const { container } = render(
      <ConsoleStoryList {...createProps(stories)} />,
    );

    await waitFor(() => {
      const rows = container.querySelectorAll('li.console-story-list-row');
      expect(rows).toHaveLength(stories.length);
      expect(
        Array.from(rows).every(
          (row) =>
            !row.classList.contains('console-list-row-content-visibility') &&
            !row.classList.contains(
              'console-story-task-list-content-visibility',
            ),
        ),
      ).toBe(true);
    });
  });

  it('applies content visibility to expanded task lists without clipping the overflow menu', () => {
    const { container, getByRole } = render(
      <ConsoleStoryList {...createProps(makeStories(1))} />,
    );

    fireEvent.click(getByRole('button', { name: 'Show tasks' }));

    const row = container.querySelector('li.console-story-list-row');
    const taskList = row?.querySelector('ul.console-story-task-list');
    const overflowButton = row?.querySelector('.console-story-overflow-btn');

    expect(taskList).not.toBeNull();
    expect(taskList).toHaveClass('console-story-task-list-content-visibility');
    expect(overflowButton).not.toBeNull();
    expect(taskList?.contains(overflowButton ?? null)).toBe(false);
  });

  it('renders all stories on the first render when there are 12 or fewer', () => {
    const stories = makeStories(12);
    const { container } = render(
      <ConsoleStoryList {...createProps(stories)} />,
    );

    expect(getStoryNames(container)).toEqual(
      stories.map((story) => story.storyName),
    );
  });

  it('shows the loading message without story rows while loading', () => {
    const { container } = render(
      <ConsoleStoryList {...createProps(makeStories(30), true)} />,
    );

    expect(container).toHaveTextContent('Loading stories...');
    expect(
      container.querySelectorAll('li.console-story-list-row'),
    ).toHaveLength(0);
  });
});
