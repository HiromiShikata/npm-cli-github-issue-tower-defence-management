import { fireEvent, render, within } from '@testing-library/react';
import type { ConsoleStoryEntry } from '../../logic/types';
import {
  ConsoleStoryList,
  type ConsoleStoryListProps,
} from './ConsoleStoryList';

const stories: ConsoleStoryEntry[] = [
  {
    storyName: 'Visible above',
    storyOptionId: 'visible-above',
    color: 'BLUE',
    description: 'blue description',
    openItemCount: 1,
    storyViewUrl: null,
    items: [],
  },
  {
    storyName: 'Hidden between',
    storyOptionId: 'hidden-between',
    color: 'GREEN',
    description: 'green description',
    openItemCount: 1,
    storyViewUrl: null,
    items: [],
  },
  {
    storyName: 'Visible below',
    storyOptionId: 'visible-below',
    color: 'PURPLE',
    description: 'purple description',
    openItemCount: 1,
    storyViewUrl: null,
    items: [],
  },
  {
    storyName: 'Visible bottom',
    storyOptionId: 'visible-bottom',
    color: 'YELLOW',
    description: 'yellow description',
    openItemCount: 1,
    storyViewUrl: null,
    items: [],
  },
];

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
  onReorderStory: jest.fn() as unknown as ConsoleStoryListProps['onReorderStory'],
  onSortStoriesByColor: () => Promise.resolve(),
  onDeleteStory: () => Promise.resolve(),
  onRenameStory: () => Promise.resolve(),
  onUpdateDescription: () => Promise.resolve(),
  optimisticColors: {},
  colorChangeInFlight: null,
  colorErrors: {},
  onOpenItem: () => undefined,
  selectedStatuses: ['Unread'],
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

describe('ConsoleStoryList reorder controls with filtered stories', () => {
  it.each([
    {
      name: 'a saved status selection',
      props: {
        isStatusSelectionDefault: false,
        selectedStatuses: ['Unread'],
      },
    },
    {
      name: 'Hide archived enabled',
      props: {
        isStatusSelectionDefault: true,
        selectedStatuses: [],
        hideArchived: true,
      },
    },
  ])(
    'enables the middle visible story controls with $name and provides no lock tooltip',
    ({ props }) => {
      const { container } = render(
        <ConsoleStoryList {...baseProps} {...props} />,
      );
      const row = rowNamed(container, 'Visible below');
      const up = within(row).getByRole('button', { name: 'Move up' });
      const down = within(row).getByRole('button', { name: 'Move down' });

      expect({
        up: up.hasAttribute('disabled'),
        down: down.hasAttribute('disabled'),
      }).toEqual({
        up: false,
        down: false,
      });
      expect(up).not.toHaveAttribute('title');
      expect(down).not.toHaveAttribute('title');
    },
  );

  it('uses the adjacent visible story as the reorder target in both directions', () => {
    const onReorderStory = jest.fn().mockResolvedValue(undefined);
    const { container } = render(
      <ConsoleStoryList
        {...baseProps}
        onReorderStory={
          onReorderStory as unknown as ConsoleStoryListProps['onReorderStory']
        }
      />,
    );

    fireEvent.click(
      within(rowNamed(container, 'Visible above')).getByRole('button', {
        name: 'Move down',
      }),
    );
    fireEvent.click(
      within(rowNamed(container, 'Visible bottom')).getByRole('button', {
        name: 'Move up',
      }),
    );

    expect(onReorderStory.mock.calls).toEqual([
      ['visible-above', 'down', 'visible-below'],
      ['visible-below', 'up', 'visible-above'],
    ]);
  });

  it('disables the first visible up and last visible down controls while filtered', () => {
    const { container } = render(<ConsoleStoryList {...baseProps} />);

    expect(
      within(rowNamed(container, 'Visible above')).getByRole('button', {
        name: 'Move up',
      }),
    ).toBeDisabled();
    expect(
      within(rowNamed(container, 'Visible below')).getByRole('button', {
        name: 'Move down',
      }),
    ).toBeDisabled();
  });
});
