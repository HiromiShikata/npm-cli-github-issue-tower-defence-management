import { useOptimistic, useTransition } from 'react';
import { waitForNextPaint } from '../../logic/consoleNextPaint';
import type { ConsoleStoryWrite } from '../../logic/consoleStoryWrite';
import { applyConsoleStoryWrite } from '../../logic/consoleStoryWrite';
import {
  ConsoleStoryList,
  type ConsoleStoryListProps,
} from './ConsoleStoryList';

export type { ConsoleStoryListProps };

export const ConsoleStoryReorderableList = (props: ConsoleStoryListProps) => {
  const [optimisticStories, addOptimisticStoryWrite] = useOptimistic(
    props.stories,
    (currentStories: typeof props.stories, write: ConsoleStoryWrite) =>
      applyConsoleStoryWrite(currentStories, write),
  );
  const [, startTransition] = useTransition();

  const handleReorderStory: ConsoleStoryListProps['onReorderStory'] = (
    storyOptionId,
    direction,
    targetStoryOptionId,
  ) =>
    new Promise<void>((resolve, reject) => {
      startTransition(async () => {
        const write: ConsoleStoryWrite = {
          type: 'reorder',
          storyOptionId,
          direction,
          targetStoryOptionId,
        };
        addOptimisticStoryWrite(write);
        const written = props.onReorderStory(
          storyOptionId,
          direction,
          targetStoryOptionId,
        );
        written.then(resolve, reject);
        await Promise.allSettled([written, waitForNextPaint()]);
      });
    });

  return (
    <ConsoleStoryList
      {...props}
      stories={optimisticStories}
      onReorderStory={handleReorderStory}
    />
  );
};
