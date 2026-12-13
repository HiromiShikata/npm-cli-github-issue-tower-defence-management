import { fireEvent, render, within } from '@testing-library/react';
import type {
  ConsoleFieldOption,
  ConsoleListItem,
  ConsoleStoryEntry,
} from '../../logic/types';
import {
  ConsoleStoryList,
  type ConsoleStoryListProps,
  type ConsoleStoryTaskActions,
} from './ConsoleStoryList';

const item: ConsoleListItem = {
  number: 8001,
  title: 'Reactivation task',
  url: 'https://github.com/demo/repo/issues/8001',
  repo: 'demo/repo',
  nameWithOwner: 'demo/repo',
  projectItemId: 'item-8001',
  itemId: 'item-8001',
  isPr: false,
  story: 'Reactivation story',
  status: 'Todo by human',
  agent: 'developer',
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-06-13T08:18:45.000Z',
  relatedOpenPullRequestUrls: [],
};

const agentOptions: ConsoleFieldOption[] = [
  { id: 'agent-developer', name: 'developer', color: 'BLUE' },
];

const statusFieldOptions: ConsoleFieldOption[] = [
  { id: 'status-todo', name: 'Todo by human', color: 'GRAY' },
];

const buildTaskActions = (): ConsoleStoryTaskActions => ({
  onSetStory: () => Promise.resolve(),
  onSetAgent: () => Promise.resolve(),
  onSetStatus: () => Promise.resolve(),
  onSetDependedIssueUrl: () => Promise.resolve(),
  onSetNextActionDate: () => Promise.resolve(),
  onSetNextActionHour: () => Promise.resolve(),
});

const renderRow = (item: ConsoleListItem) => {
  const stories: ConsoleStoryEntry[] = [
    {
      storyName: 'Reactivation story',
      storyOptionId: 'reactivation-story',
      color: 'BLUE',
      description: '',
      openItemCount: 1,
      storyViewUrl: null,
      items: [item],
    },
  ];
  const props: ConsoleStoryListProps = {
    stories,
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
    agentOptions,
    statusFieldOptions,
    hiddenRowFields: [],
    onToggleRowField: () => undefined,
    taskActions: buildTaskActions(),
    now: Date.parse('2026-12-13T10:30:00.000Z'),
  };
  const rendered = render(<ConsoleStoryList {...props} />);
  fireEvent.click(rendered.getByRole('button', { name: 'Show tasks' }));
  return rendered;
};

describe('ConsoleStoryList reactivation pending rows', () => {
  it.each([
    {
      name: 'no pending trigger',
      changes: {},
      pending: false,
    },
    {
      name: 'depended issue URL',
      changes: { dependedIssueUrls: ['https://github.com/demo/repo/issues/5'] },
      pending: true,
    },
    {
      name: 'future hour today',
      changes: { nextActionHour: 11 },
      pending: true,
    },
    {
      name: 'tomorrow date',
      changes: { nextActionDate: '2026-12-14T00:00:00.000Z' },
      pending: true,
    },
    {
      name: 'past date',
      changes: { nextActionDate: '2026-12-12T00:00:00.000Z' },
      pending: false,
    },
    {
      name: 'arrived hour',
      changes: { nextActionHour: 10 },
      pending: false,
    },
  ])('$name marks only pending rows', ({ changes, pending }) => {
    const { container, getByRole } = renderRow({ ...item, ...changes });
    const titleButton = getByRole('button', { name: item.title });
    const row = titleButton.closest('li');
    expect(row).not.toBeNull();
    expect(
      within(row as HTMLElement).getByRole('button', { name: item.title }),
    ).toBe(titleButton);
    expect(row).toHaveClass('console-story-task-row');
    if (pending) {
      expect(row).toHaveClass('console-story-task-row--reactivation-pending');
    } else {
      expect(row).not.toHaveClass(
        'console-story-task-row--reactivation-pending',
      );
    }
    expect(
      within(row as HTMLElement).getByLabelText('Set status'),
    ).toBeInTheDocument();
    expect(container.querySelectorAll('.console-story-task-row')).toHaveLength(
      1,
    );
  });
});
