export type ConsoleV2StoryWriteSend = <T>(
  write: () => Promise<T>,
) => Promise<T>;

export type ConsoleV2StoryWriteTask<T> = (
  sendV2StoryWrite: ConsoleV2StoryWriteSend,
  v1StoryRequestFollowedV2Write: () => boolean,
) => Promise<T>;

export type ConsoleV2StoryWriteTurn = {
  runV2StoryWrite: <T>(task: ConsoleV2StoryWriteTask<T>) => Promise<T>;
  runV1StoryRequest: (
    handle: (release: () => void, disarmAnswerLimit: () => void) => void,
  ) => void;
};

export class V1StoryRequestInProgressError extends Error {
  constructor() {
    super('V1 story request is still in progress');
    this.name = 'V1StoryRequestInProgressError';
  }
}

export class V2StoryWriteWaitLimitError extends Error {
  constructor() {
    super('V2 story write wait limit elapsed');
    this.name = 'V2StoryWriteWaitLimitError';
  }
}

export class ConsoleV2StoryWriteOvertakenByV1Error extends Error {
  constructor() {
    super('V2 story write was overtaken by a V1 story request');
    this.name = 'ConsoleV2StoryWriteOvertakenByV1Error';
  }
}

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
  type PendingV2Write = {
    start: () => void;
    waiting: boolean;
    timer?: ReturnType<typeof setTimeout>;
  };
  const pendingV2: PendingV2Write[] = [];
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
    clearTimeout(request.timer);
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

  const armV2WaitLimit = (
    request: PendingV2Write,
    reject: (error: Error) => void,
  ): void => {
    request.timer = setTimeout(() => {
      if (!request.waiting) return;
      request.waiting = false;
      const index = pendingV2.indexOf(request);
      if (index >= 0) pendingV2.splice(index, 1);
      reject(
        v1InFlight > 0
          ? new V1StoryRequestInProgressError()
          : new V2StoryWriteWaitLimitError(),
      );
    }, v2WaitLimitMilliseconds);
  };

  const runTask = async <T>(task: ConsoleV2StoryWriteTask<T>): Promise<T> => {
    const v1SequenceAtStart = v1StartedSequence;
    let v1SequenceAtAnswer: number | null = null;
    const v1StoryRequestFollowedV2Write = (): boolean =>
      v1SequenceAtAnswer === v1SequenceAtStart &&
      v1StartedSequence > v1SequenceAtAnswer;
    const sendV2StoryWrite: ConsoleV2StoryWriteSend = async <R>(
      write: () => Promise<R>,
    ) => {
      if (v1StartedSequence !== v1SequenceAtStart)
        throw new ConsoleV2StoryWriteOvertakenByV1Error();
      const rawWrite = Promise.resolve().then(write);
      v1SequenceAtAnswer = null;
      activeWrites.add(rawWrite);
      void rawWrite.catch(() => undefined);
      void rawWrite
        .finally(() => {
          v1SequenceAtAnswer = v1StartedSequence;
          activeWrites.delete(rawWrite);
          admitPendingV1();
          schedule();
        })
        .catch(() => undefined);
      return rawWrite;
    };
    return task(sendV2StoryWrite, v1StoryRequestFollowedV2Write);
  };

  return {
    runV2StoryWrite: <T>(task: ConsoleV2StoryWriteTask<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const request: PendingV2Write = {
          waiting: true,
          start: (): void => {
            v2Running = true;
            void Promise.resolve()
              .then(() => runTask(task))
              .then(
                (value) => {
                  resolve(value);
                  v2Running = false;
                  schedule();
                },
                (error: unknown) => {
                  if (error instanceof ConsoleV2StoryWriteOvertakenByV1Error) {
                    request.waiting = true;
                    pendingV2.unshift(request);
                    armV2WaitLimit(request, reject);
                    v2Running = false;
                    schedule();
                    return;
                  }
                  reject(
                    error instanceof Error
                      ? error
                      : new Error('V2 story write failed', { cause: error }),
                  );
                  v2Running = false;
                  schedule();
                },
              );
          },
        };
        armV2WaitLimit(request, reject);
        pendingV2.push(request);
        schedule();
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
