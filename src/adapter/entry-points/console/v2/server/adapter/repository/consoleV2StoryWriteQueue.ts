export type ConsoleV2StoryWriteTurn = {
  runV2StoryWrite: <T>(task: () => Promise<T>) => Promise<T>;
  runV1StoryRequest: (
    handle: (release: () => void, disarmAnswerLimit: () => void) => void,
  ) => void;
};

const v1StoryRequestInProgressError = (): Error => {
  const error = new Error('V1 story request is still in progress');
  error.name = 'V1StoryRequestInProgressError';
  return error;
};

const v2StoryWriteWaitLimitError = (): Error => {
  const error = new Error('V2 story write wait limit elapsed');
  error.name = 'V2StoryWriteWaitLimitError';
  return error;
};

export const createConsoleV2StoryWriteTurn = (input: {
  v1AnswerLimitMilliseconds: number;
  v2WaitLimitMilliseconds?: number;
  logError: (error: unknown) => void;
}): ConsoleV2StoryWriteTurn => {
  let v2Running = false;
  let v1InFlight = 0;
  const v1Waiting: ((
    release: () => void,
    disarmAnswerLimit: () => void,
  ) => void)[] = [];
  const v2Waiting: {
    start: () => void;
    waiting: boolean;
  }[] = [];

  const schedule = (): void => {
    while (!v2Running) {
      const admit = v1Waiting.shift();
      if (admit !== undefined) {
        admitV1(admit);
        continue;
      }
      if (v1InFlight > 0) return;
      const start = v2Waiting.shift();
      if (start === undefined) return;
      start.start();
    }
  };

  const admitV1 = (
    handle: (release: () => void, disarmAnswerLimit: () => void) => void,
  ): void => {
    v1InFlight += 1;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      clearTimeout(limit);
      v1InFlight -= 1;
      schedule();
    };
    const disarmAnswerLimit = (): void => clearTimeout(limit);
    const limit = setTimeout(() => {
      input.logError(
        new Error(
          `A V1 story request did not answer within ${input.v1AnswerLimitMilliseconds} ms; the V2 story write turn is released`,
        ),
      );
      release();
    }, input.v1AnswerLimitMilliseconds);
    handle(release, disarmAnswerLimit);
  };

  return {
    runV2StoryWrite: <T>(task: () => Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        let timedOut = false;
        const limit = setTimeout(() => {
          timedOut = true;
          if (waitingEntry.waiting) {
            const index = v2Waiting.indexOf(waitingEntry);
            if (index >= 0) v2Waiting.splice(index, 1);
          }
          reject(
            waitingEntry.waiting && v1InFlight > 0
              ? v1StoryRequestInProgressError()
              : v2StoryWriteWaitLimitError(),
          );
        }, input.v2WaitLimitMilliseconds ?? 15_000);
        const waitingEntry = {
          waiting: true,
          start: () => {
            waitingEntry.waiting = false;
            v2Running = true;
            Promise.resolve()
              .then(task)
              .then(
                (value) => {
                  if (!timedOut) resolve(value);
                },
                (error: unknown) => {
                  if (!timedOut)
                    reject(
                      error instanceof Error
                        ? error
                        : new Error('V2 story write failed', { cause: error }),
                    );
                },
              )
              .finally(() => {
                clearTimeout(limit);
                v2Running = false;
                schedule();
              });
          },
        };
        v2Waiting.push(waitingEntry);
        schedule();
      }),
    runV1StoryRequest: (handle) => {
      v1Waiting.push(handle);
      schedule();
    },
  };
};

export const consoleV2StoryWriteTurn = createConsoleV2StoryWriteTurn({
  v1AnswerLimitMilliseconds: 60_000,
  v2WaitLimitMilliseconds: 15_000,
  logError: (error) =>
    console.error('V1 story request did not answer in time:', error),
});

export const runConsoleV2StoryWriteExclusively =
  consoleV2StoryWriteTurn.runV2StoryWrite;
