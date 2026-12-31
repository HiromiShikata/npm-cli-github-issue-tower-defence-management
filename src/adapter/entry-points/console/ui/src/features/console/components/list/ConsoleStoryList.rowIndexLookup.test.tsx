import { act, fireEvent, render, within } from '@testing-library/react';
import type { ConsoleListItem, ConsoleStoryEntry } from '../../logic/types';
import {
  ConsoleStoryList,
  type ConsoleStoryListProps,
} from './ConsoleStoryList';

const makeItem = (number: number): ConsoleListItem => ({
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
});

const makeStory = (
  storyName: string,
  storyOptionId: string,
  itemCount: number,
): ConsoleStoryEntry => ({
  storyName,
  storyOptionId,
  color: 'BLUE',
  description: '',
  openItemCount: itemCount,
  storyViewUrl: null,
  items: Array.from({ length: itemCount }, (_, index) =>
    makeItem(Number(storyOptionId) + index),
  ),
});

const baseProps: Omit<ConsoleStoryListProps, 'stories' | 'onReorderStory'> = {
  isLoading: false,
  error: null,
  hideArchived: true,
  showDone: false,
  hideTriggered: false,
  hideEmptyStories: true,
  onCreateIssue: () => Promise.resolve(),
  onAddStory: () => Promise.resolve(),
  onSelectColor: () => undefined,
  onToggleHideArchived: () => undefined,
  onToggleHideTriggered: () => undefined,
  onToggleHideEmptyStories: () => undefined,
  onSortStoriesByColor: () => Promise.resolve(),
  onDeleteStory: () => Promise.resolve(),
  onRenameStory: () => Promise.resolve(),
  onUpdateDescription: () => Promise.resolve(),
  optimisticColors: {},
  colorChangeInFlight: null,
  colorErrors: {},
  onOpenItem: () => undefined,
  selectedStatuses: [],
  statusOptionNames: ['Unread', 'Preparation'],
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

const rowNamed = (container: HTMLElement, storyName: string): HTMLElement => {
  const row = Array.from(
    container.querySelectorAll<HTMLElement>('li.console-story-list-row'),
  ).find((candidate) => candidate.textContent?.includes(storyName));
  if (row === undefined) {
    throw new Error(`story row not found: ${storyName}`);
  }
  return row;
};

const cases: Array<{
  name: string;
  stories: ConsoleStoryEntry[];
}> = [
  {
    name: 'three stories with a hidden middle row',
    stories: [
      makeStory('First visible', '1', 1),
      makeStory('Hidden middle', '2', 0),
      makeStory('Last visible', '3', 1),
    ],
  },
  {
    name: 'four stories with hidden rows around the visible middle',
    stories: [
      makeStory('Visible first', '10', 1),
      makeStory('Hidden before middle', '11', 0),
      makeStory('Visible middle', '12', 1),
      makeStory('Visible last', '13', 1),
    ],
  },
];

describe('ConsoleStoryList row index lookup', () => {
  it.each(cases)('uses visible row indexes for $name', async ({ stories }) => {
    const onReorderStory = jest.fn().mockResolvedValue(undefined);
    const { container } = render(
      <ConsoleStoryList
        {...baseProps}
        stories={stories}
        onReorderStory={
          onReorderStory as unknown as ConsoleStoryListProps['onReorderStory']
        }
      />,
    );
    const visibleStories = stories.filter((story) => story.items.length > 0);

    expect(
      visibleStories.map((story) => rowNamed(container, story.storyName)),
    ).toHaveLength(visibleStories.length);
    for (const [index, story] of visibleStories.entries()) {
      const row = rowNamed(container, story.storyName);
      expect(
        within(row).getByRole('button', { name: 'Move up' }),
      ).toHaveProperty('disabled', index === 0);
      expect(
        within(row).getByRole('button', { name: 'Move down' }),
      ).toHaveProperty('disabled', index === visibleStories.length - 1);
      if (index < visibleStories.length - 1) {
        await act(async () => {
          fireEvent.click(
            within(row).getByRole('button', { name: 'Move down' }),
          );
        });
      }
    }

    expect(onReorderStory.mock.calls).toEqual(
      visibleStories
        .slice(0, -1)
        .map((story, index) => [
          story.storyOptionId,
          'down',
          visibleStories[index + 1]?.storyOptionId,
        ]),
    );
  });
});
