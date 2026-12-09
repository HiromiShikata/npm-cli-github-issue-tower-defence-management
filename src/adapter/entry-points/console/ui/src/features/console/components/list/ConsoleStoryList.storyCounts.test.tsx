import { render } from '@testing-library/react';
import type { ConsoleListItem, ConsoleStoryEntry } from '../../logic/types';
import {
  ConsoleStoryList,
  type ConsoleStoryListProps,
} from './ConsoleStoryList';

const makeItem = (
  number: number,
  overrides: Partial<ConsoleListItem> = {},
): ConsoleListItem => ({
  number,
  title: `Task ${number}`,
  url: `https://github.com/demo/repo/issues/${number}`,
  repo: 'demo/repo',
  nameWithOwner: 'demo/repo',
  projectItemId: `item-${number}`,
  itemId: `item-${number}`,
  isPr: false,
  story: 'Story',
  status: 'Preparation',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-06-13T08:18:45.000Z',
  relatedOpenPullRequestUrls: [],
  ...overrides,
});

const stories: ConsoleStoryEntry[] = [
  {
    storyName: 'Console port',
    storyOptionId: 'console-port',
    color: 'BLUE',
    description: '',
    openItemCount: 2,
    storyViewUrl: null,
    items: [
      makeItem(1, { title: 'Write status filter tests' }),
      makeItem(2, {
        title: 'Confirm Reactivation Trigger display',
        nextActionDate: '2026-11-10',
      }),
      makeItem(3, { title: 'Archive old board fields', status: 'Done' }),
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
      makeItem(4, {
        title: 'Collect invoice template feedback',
        status: 'Awaiting Owner',
        dependedIssueUrls: ['https://github.com/demo/repo/issues/40'],
      }),
      makeItem(5, { title: 'Draft invoice export spec' }),
    ],
  },
  {
    storyName: 'Empty planning story',
    storyOptionId: 'empty-planning',
    color: 'PURPLE',
    description: '',
    openItemCount: 0,
    storyViewUrl: null,
    items: [],
  },
  {
    storyName: 'Archived story',
    storyOptionId: 'archived-story',
    color: 'GRAY',
    description: '',
    openItemCount: 0,
    storyViewUrl: null,
    items: [],
  },
  {
    storyName: 'Waiting on vendor',
    storyOptionId: 'waiting-on-vendor',
    color: 'GREEN',
    description: '',
    openItemCount: 1,
    storyViewUrl: null,
    items: [makeItem(6, { title: 'Wait for vendor reply', nextActionHour: 9 })],
  },
];

const statusOptionNames = ['Awaiting Owner', 'Preparation', 'Done'];

const baseProps: ConsoleStoryListProps = {
  stories,
  isLoading: false,
  error: null,
  hideArchived: true,
  showDone: false,
  hideTriggered: false,
  hideEmptyStories: false,
  onCreateIssue: () => Promise.resolve(),
  onAddStory: () => Promise.resolve(),
  onSelectColor: () => undefined,
  onToggleHideArchived: () => undefined,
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
  statusOptionNames,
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
};

const summaryText = (container: HTMLElement): string | null | undefined =>
  container.querySelector('[data-testid="console-story-count-summary"]')
    ?.textContent;

describe('ConsoleStoryList filtered and total counts', () => {
  it('shows Tasks and Stories as filtered / total', () => {
    const { container } = render(
      <ConsoleStoryList {...baseProps} hideArchived={false} />,
    );
    expect(summaryText(container)).toContain('Tasks 5 / 5');
    expect(summaryText(container)).toContain('Stories 4 / 4');
  });

  it.each([
    {
      name: 'Hide archived',
      props: { hideArchived: true },
      tasks: '5 / 5',
      storiesCount: '4 / 4',
    },
    {
      name: 'Hide triggered',
      props: { hideArchived: false, hideTriggered: true },
      tasks: '3 / 5',
      storiesCount: '4 / 4',
    },
    {
      name: 'Hide empty',
      props: { hideArchived: false, hideEmptyStories: true },
      tasks: '5 / 5',
      storiesCount: '3 / 4',
    },
  ])(
    'changes the filtered numbers immediately and keeps the totals when $name is on',
    ({ props, tasks, storiesCount }) => {
      const { container, rerender } = render(
        <ConsoleStoryList {...baseProps} hideArchived={false} />,
      );
      rerender(<ConsoleStoryList {...baseProps} {...props} />);
      expect(summaryText(container)).toContain(`Tasks ${tasks}`);
      expect(summaryText(container)).toContain(`Stories ${storiesCount}`);
    },
  );

  it('keeps the totals when a status selection is applied', () => {
    const { container } = render(
      <ConsoleStoryList
        {...baseProps}
        hideArchived={false}
        selectedStatuses={['Awaiting Owner']}
      />,
    );
    expect(summaryText(container)).toMatch(/Tasks \d+ \/ 5/);
    expect(summaryText(container)).toMatch(/Stories \d+ \/ 4/);
    expect(summaryText(container)).not.toContain('Stories 4 / 4');
  });
});
