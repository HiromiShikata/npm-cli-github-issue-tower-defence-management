let storyWriteQueue: Promise<unknown> = Promise.resolve();

export const runStoryWriteExclusively = <T>(
  task: () => Promise<T>,
): Promise<T> => {
  const run = storyWriteQueue.then(task, task);
  storyWriteQueue = run.catch(() => undefined);
  return run;
};
