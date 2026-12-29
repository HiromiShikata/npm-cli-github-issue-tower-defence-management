import { useState, useTransition } from 'react';
import { flushSync } from 'react-dom';
import {
  applyConsoleStoryWrite,
  type ConsoleStoryWrite,
} from '../../logic/consoleStoryWrite';
import {
  ConsoleStoryList,
  type ConsoleStoryListProps,
} from './ConsoleStoryList';

const waitForNextPaint = (): Promise<void> => {
  if (document.visibilityState === 'hidden') {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      setTimeout(resolve, 0);
    });
  });
};

export type { ConsoleStoryListProps };

export const ConsoleStoryReorderableList = (props: ConsoleStoryListProps) => {
  const [pendingWrites, setPendingWrites] = useState<ConsoleStoryWrite[]>([]);
  const [, startTransition] = useTransition();
  const renderedStories = pendingWrites.reduce(
    (stories: typeof props.stories, write: ConsoleStoryWrite) =>
      applyConsoleStoryWrite(stories, write),
    props.stories,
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
    startTransition(async () => {
      written = props.onReorderStory(
        storyOptionId,
        direction,
        targetStoryOptionId,
      );
      await waitForNextPaint();
    });
    const writtenPromise =
      written ??
      Promise.reject(new Error('Reorder writer did not return a promise'));

    void writtenPromise
      .finally(() => {
        startTransition(() =>
          setPendingWrites((writes) =>
            writes.filter((pending) => pending !== write),
          ),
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
