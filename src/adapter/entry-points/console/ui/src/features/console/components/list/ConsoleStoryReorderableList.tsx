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
    (currentStories: typeof props.stories, write: ConsoleStoryWrite | null) =>
      write === null
        ? props.stories
        : applyConsoleStoryWrite(currentStories, write),
  );
  const [isPending, startTransition] = useTransition();

  const handleReorderStory: ConsoleStoryListProps['onReorderStory'] = (
    storyOptionId,
    direction,
    targetStoryOptionId,
  ) =>
    new Promise<void>((resolve, reject) => {
      startTransition(() => {
        const actionPromise = (async () => {
          const write: ConsoleStoryWrite = {
            type: 'reorder',
            storyOptionId,
            direction,
            targetStoryOptionId,
          };
          addOptimisticStoryWrite(write);

          let writePromise: Promise<void>;
          try {
            writePromise = props.onReorderStory(
              storyOptionId,
              direction,
              targetStoryOptionId,
            );
          } catch (error) {
            writePromise = Promise.reject(error);
          }

          const [writeResult] = await Promise.allSettled([
            writePromise,
            waitForNextPaint(),
          ]);
          if (writeResult.status === 'rejected') {
            addOptimisticStoryWrite(null);
            setTimeout(() => reject(writeResult.reason), 0);
            return;
          }
          queueMicrotask(resolve);
        })();
        void actionPromise.catch(() => undefined);
        return actionPromise;
      });
    });

  return (
    <ConsoleStoryList
      {...props}
      stories={isPending ? optimisticStories : props.stories}
      onReorderStory={handleReorderStory}
    />
  );
};
