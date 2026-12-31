import { useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  applyConsoleStoryWrite,
  type ConsoleStoryWrite,
} from '../../logic/consoleStoryWrite';
import {
  ConsoleStoryList,
  type ConsoleStoryListProps,
} from './ConsoleStoryList';

export type { ConsoleStoryListProps };

export const ConsoleStoryReorderableList = (props: ConsoleStoryListProps) => {
  const [pendingWrites, setPendingWrites] = useState<ConsoleStoryWrite[]>([]);
  const renderedStories = useMemo(
    () =>
      pendingWrites.reduce(
        (stories: typeof props.stories, write: ConsoleStoryWrite) => {
          const nextStories = applyConsoleStoryWrite(stories, write);
          const currentIds = props.stories.map((story) => story.storyOptionId);
          const nextIds = nextStories.map((story) => story.storyOptionId);
          const parentAlreadyApplied =
            currentIds.length === nextIds.length &&
            currentIds.every(
              (storyOptionId, index) => storyOptionId === nextIds[index],
            );
          return parentAlreadyApplied ? stories : nextStories;
        },
        props.stories,
      ),
    [pendingWrites, props.stories],
  );

  const handleReorderStory: ConsoleStoryListProps['onReorderStory'] = (
    storyOptionId,
    direction,
    targetStoryOptionId,
  ) => {
    const write: ConsoleStoryWrite = {
      type: 'reorder',
      storyOptionId,
      direction,
      targetStoryOptionId,
    };
    flushSync(() => setPendingWrites((writes) => [...writes, write]));

    let written: ReturnType<ConsoleStoryListProps['onReorderStory']> | null =
      null;
    written = props.onReorderStory(
      storyOptionId,
      direction,
      targetStoryOptionId,
    );
    const writtenPromise =
      written ??
      Promise.reject(new Error('Reorder writer did not return a promise'));

    void writtenPromise
      .finally(() => {
        setPendingWrites((writes) =>
          writes.filter((pending) => pending !== write),
        );
      })
      .catch(() => undefined);

    return writtenPromise;
  };

  return (
    <ConsoleStoryList
      {...props}
      stories={renderedStories}
      onReorderStory={handleReorderStory}
    />
  );
};
