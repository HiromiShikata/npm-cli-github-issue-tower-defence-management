import { fireEvent, render } from '@testing-library/react';
import type { ConsoleListItem, ConsoleStoryEntry } from '../../logic/types';
import {
  ConsoleStoryList,
  type ConsoleStoryListProps,
} from './ConsoleStoryList';

const makeItem = (number: number, title: string): ConsoleListItem => ({
  number,
  title,
  url: `https://github.com/demo/repo/issues/${number}`,
  repo: 'demo/repo',
  nameWithOwner: 'demo/repo',
  projectItemId: `item-${number}`,
  itemId: `item-${number}`,
  isPr: false,
  story: 'Invented story',
  status: 'Preparation',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-06-13T08:18:45.000Z',
  relatedOpenPullRequestUrls: [],
});

const stories: ConsoleStoryEntry[] = [
  {
    storyName: 'Road map',
    storyOptionId: 'road-map',
    color: 'BLUE',
    description: 'Planning details',
    openItemCount: 2,
    storyViewUrl: null,
    items: [makeItem(1, 'Prepare report'), makeItem(2, 'Unrelated task')],
  },
  {
    storyName: 'Operations',
    storyOptionId: 'operations',
    color: 'PURPLE',
    description: '',
    openItemCount: 1,
    storyViewUrl: null,
    items: [makeItem(3, 'Other work')],
  },
];

const baseProps: ConsoleStoryListProps = {
  stories,
  isLoading: false,
  error: null,
  hideArchived: false,
  showDone: false,
  searchQuery: 'prepare',
  onSearchQueryChange: () => undefined,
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

const summaryText = (container: HTMLElement): string =>
  container.querySelector('[data-testid="console-story-count-summary"]')
    ?.textContent ?? '';

describe('ConsoleStoryList story search', () => {
  it('renders the search input, filters task matches, expands them, and updates counts', () => {
    const onSearchQueryChange = jest.fn();
    const { container, getByTestId } = render(
      <ConsoleStoryList
        {...baseProps}
        onSearchQueryChange={onSearchQueryChange}
      />,
    );
    expect(getByTestId('console-story-search-input')).toHaveValue('prepare');
    fireEvent.change(getByTestId('console-story-search-input'), {
      target: { value: 'report' },
    });
    expect(onSearchQueryChange).toHaveBeenCalledWith('report');
    expect(container.querySelectorAll('.console-story-list-row')).toHaveLength(
      1,
    );
    expect(
      container.querySelector('.console-story-list-row'),
    ).toHaveTextContent('Road map');
    expect(
      container.querySelector('.console-story-task-list'),
    ).toHaveTextContent('Prepare report');
    expect(
      container.querySelector('.console-story-task-list'),
    ).not.toHaveTextContent('Unrelated task');
    expect(summaryText(container)).toContain('Tasks 1 / 3');
    expect(summaryText(container)).toContain('Stories 1 / 2');
  });

  it('keeps name matches collapsed, allows a manual toggle, and resets the override when the query changes', () => {
    const { container, getByRole, rerender } = render(
      <ConsoleStoryList {...baseProps} searchQuery="road" />,
    );
    expect(container.querySelector('.console-story-task-list')).toBeNull();
    fireEvent.click(getByRole('button', { name: 'Show tasks' }));
    expect(
      container.querySelector('.console-story-task-list'),
    ).toBeInTheDocument();
    fireEvent.click(getByRole('button', { name: 'Hide tasks' }));
    expect(container.querySelector('.console-story-task-list')).toBeNull();
    rerender(<ConsoleStoryList {...baseProps} searchQuery="report" />);
    expect(
      container.querySelector('.console-story-task-list'),
    ).toBeInTheDocument();
  });
});
