import { fireEvent, render, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { applyConsoleStoryWrite } from '../../logic/consoleStoryWrite';
import type { ConsoleStoryEntry } from '../../logic/types';
import {
  type ConsoleStoryListProps,
  ConsoleStoryReorderableList,
} from './ConsoleStoryReorderableList';

const stories: ConsoleStoryEntry[] = ['Alpha', 'Bravo', 'Charlie'].map(
  (storyName) => ({
    storyName,
    storyOptionId: storyName.toLowerCase(),
    color: 'BLUE',
    description: '',
    openItemCount: 0,
    storyViewUrl: null,
    items: [],
  }),
);

const baseProps: Omit<ConsoleStoryListProps, 'onReorderStory'> = {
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

const rowNames = (container: HTMLElement): string[] =>
  Array.from(
    container.querySelectorAll<HTMLElement>('li.console-story-list-row'),
  ).map((row) => row.querySelector('.console-storytag')?.textContent ?? '');

const rowNamed = (container: HTMLElement, name: string): HTMLElement => {
  const row = Array.from(
    container.querySelectorAll<HTMLElement>('li.console-story-list-row'),
  ).find((candidate) => candidate.textContent?.includes(name));
  if (row === undefined) throw new Error(`Story row not found: ${name}`);
  return row;
};

const PaintParent = ({ durableWrites }: { durableWrites: string[] }) => {
  const [currentStories, setCurrentStories] = useState(stories);
  const [toast, setToast] = useState('');
  return (
    <>
      <span>{toast}</span>
      <ConsoleStoryReorderableList
        {...baseProps}
        stories={currentStories}
        onReorderStory={(storyOptionId, direction, targetStoryOptionId) => {
          setCurrentStories((previousStories) =>
            applyConsoleStoryWrite(previousStories, {
              type: 'reorder',
              storyOptionId,
              direction,
              targetStoryOptionId,
            }),
          );
          setToast(`Story moved ${direction}`);
          durableWrites.push(
            `${storyOptionId}:${direction}:${targetStoryOptionId}`,
          );
          return Promise.resolve();
        }}
      />
    </>
  );
};

describe('ConsoleStoryReorderableList reorder paint contract', () => {
  it('updates the order before the parent toast and calls the durable writer in the click', async () => {
    const durableWrites: string[] = [];
    const { container, queryByText } = render(
      <PaintParent durableWrites={durableWrites} />,
    );

    const reactActEnvironment = globalThis as typeof globalThis & {
      IS_REACT_ACT_ENVIRONMENT?: boolean;
    };
    const previousActEnvironment = reactActEnvironment.IS_REACT_ACT_ENVIRONMENT;
    try {
      reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
      within(rowNamed(container, 'Alpha'))
        .getByRole('button', { name: 'Move down' })
        .click();

      expect(rowNames(container)).toEqual(['Bravo', 'Alpha', 'Charlie']);
      expect(durableWrites).toEqual(['alpha:down:bravo']);
      expect(queryByText('Story moved down')).not.toBeInTheDocument();

      await waitFor(() => {
        expect(rowNames(container)).toEqual(['Bravo', 'Alpha', 'Charlie']);
        expect(queryByText('Story moved down')).toBeInTheDocument();
      });
    } finally {
      reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
    }
  });

  it('composes two moves made before the next paint and preserves both durable writes', () => {
    const durableWrites: string[] = [];
    const { container } = render(
      <ConsoleStoryReorderableList
        {...baseProps}
        onReorderStory={(storyOptionId, direction, targetStoryOptionId) => {
          durableWrites.push(
            `${storyOptionId}:${direction}:${targetStoryOptionId}`,
          );
          return new Promise<void>(() => undefined);
        }}
      />,
    );

    fireEvent.click(
      within(rowNamed(container, 'Alpha')).getByRole('button', {
        name: 'Move down',
      }),
    );
    fireEvent.click(
      within(rowNamed(container, 'Charlie')).getByRole('button', {
        name: 'Move up',
      }),
    );

    expect(rowNames(container)).toEqual(['Bravo', 'Charlie', 'Alpha']);
    expect(durableWrites).toEqual(['alpha:down:bravo', 'charlie:up:alpha']);
  });

  it('restores the server order and shows a failed write error', async () => {
    const { container } = render(
      <ConsoleStoryReorderableList
        {...baseProps}
        onReorderStory={() => Promise.reject(new Error('write failed'))}
      />,
    );

    fireEvent.click(
      within(rowNamed(container, 'Alpha')).getByRole('button', {
        name: 'Move down',
      }),
    );

    await waitFor(() => {
      expect(rowNames(container)).toEqual(['Alpha', 'Bravo', 'Charlie']);
      expect(
        within(rowNamed(container, 'Alpha')).getByText('write failed'),
      ).toBeInTheDocument();
    });
  });
});
