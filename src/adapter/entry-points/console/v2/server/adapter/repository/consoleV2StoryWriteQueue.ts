export type ConsoleV2StoryWriteSend = <T>(
  write: () => Promise<T>,
) => Promise<T>;

export type ConsoleV2StoryWriteTurn = {
  runV2StoryWrite: <T>(
    task: (sendV2StoryWrite: ConsoleV2StoryWriteSend) => Promise<T>,
  ) => Promise<T>;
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
  v1WaitForSendLimitMilliseconds?: number;
  v2WaitLimitMilliseconds?: number;
  logError: (error: unknown) => void;
}): ConsoleV2StoryWriteTurn => {
  const v1WaitForSendLimitMilliseconds =
    input.v1WaitForSendLimitMilliseconds ?? 10_000;
  const v2WaitLimitMilliseconds = input.v2WaitLimitMilliseconds ?? 15_000;
  let v1InFlight = 0;
  let v1StartedSequence = 0;
  let v2Running = false;
  const pendingV2: {
    start: () => void;
    waiting: boolean;
  }[] = [];
  const pendingV1: {
    handle: (release: () => void, disarmAnswerLimit: () => void) => void;
    timer: ReturnType<typeof setTimeout>;
  }[] = [];
  const activeWrites = new Set<Promise<unknown>>();

  const schedule = (): void => {
    if (v2Running || v1InFlight > 0 || activeWrites.size > 0) return;
    const request = pendingV2.shift();
    if (request === undefined) return;
    request.waiting = false;
    request.start();
  };

  const admitV1 = (
    handle: (release: () => void, disarmAnswerLimit: () => void) => void,
  ): void => {
    v1InFlight += 1;
    v1StartedSequence += 1;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      clearTimeout(answerLimit);
      v1InFlight -= 1;
      schedule();
    };
    const disarmAnswerLimit = (): void => clearTimeout(answerLimit);
    const answerLimit = setTimeout(() => {
      input.logError(
        new Error(
          `A V1 story request did not answer within ${input.v1AnswerLimitMilliseconds} ms; the V2 story write turn is released`,
        ),
      );
      release();
    }, input.v1AnswerLimitMilliseconds);
    try {
      handle(release, disarmAnswerLimit);
    } catch (error) {
      release();
      throw error;
    }
  };

  const admitPendingV1 = (): void => {
    while (activeWrites.size === 0 && pendingV1.length > 0) {
      const request = pendingV1.shift();
      if (request === undefined) return;
      clearTimeout(request.timer);
      admitV1(request.handle);
    }
  };

  const waitForV1 = (): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (v1InFlight === 0) {
        resolve();
        return;
      }
      let interval: ReturnType<typeof setInterval>;
      const timer = setTimeout(() => {
        clearInterval(interval);
        reject(v1StoryRequestInProgressError());
      }, v2WaitLimitMilliseconds);
      interval = setInterval(() => {
        if (v1InFlight !== 0) return;
        clearTimeout(timer);
        clearInterval(interval);
        resolve();
      }, 1);
    });

  const runTask = async <T>(
    task: (sendV2StoryWrite: ConsoleV2StoryWriteSend) => Promise<T>,
  ): Promise<T> => {
    while (true) {
      const v1SequenceAtStart = v1StartedSequence;
      const writes = new Set<Promise<unknown>>();
      const sendV2StoryWrite: ConsoleV2StoryWriteSend = async <R>(
        write: () => Promise<R>,
      ) => {
        if (v1StartedSequence !== v1SequenceAtStart)
          throw v1StoryRequestInProgressError();
        const rawWrite = Promise.resolve().then(write);
        activeWrites.add(rawWrite);
        writes.add(rawWrite);
        void rawWrite
          .finally(() => {
            activeWrites.delete(rawWrite);
            admitPendingV1();
            schedule();
          })
          .catch(() => undefined);
        return rawWrite as Promise<R>;
      };
      try {
        const value = await task(sendV2StoryWrite);
        await Promise.allSettled([...writes]);
        return value;
      } catch (error) {
        await Promise.allSettled([...writes]);
        if (
          !(error instanceof Error) ||
          error.name !== 'V1StoryRequestInProgressError'
        )
          throw error;
        await waitForV1();
      }
    }
  };

  return {
    runV2StoryWrite: <T>(
      task: (sendV2StoryWrite: ConsoleV2StoryWriteSend) => Promise<T>,
    ): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const request = {
          waiting: true,
          start: () => {
            v2Running = true;
            void runTask(task)
              .then(resolve, reject)
              .finally(() => {
                v2Running = false;
                schedule();
              });
          },
        };
        const timer = setTimeout(() => {
          if (!request.waiting) return;
          const index = pendingV2.indexOf(request);
          if (index >= 0) pendingV2.splice(index, 1);
          reject(
            v1InFlight > 0
              ? v1StoryRequestInProgressError()
              : v2StoryWriteWaitLimitError(),
          );
        }, v2WaitLimitMilliseconds);
        pendingV2.push(request);
        schedule();
        void timer;
      }),
    runV1StoryRequest: (handle) => {
      if (activeWrites.size === 0) {
        admitV1(handle);
        return;
      }
      const request = {
        handle,
        timer: setTimeout(() => {
          const index = pendingV1.indexOf(request);
          if (index >= 0) pendingV1.splice(index, 1);
          admitV1(handle);
        }, v1WaitForSendLimitMilliseconds),
      };
      pendingV1.push(request);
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
