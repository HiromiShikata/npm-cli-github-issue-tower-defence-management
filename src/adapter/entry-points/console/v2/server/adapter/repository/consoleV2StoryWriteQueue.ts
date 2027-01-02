import { observeGithubRequestConnectionLoss } from '../../../../../../repositories/githubRequestConnectionLossObserver';

export type ConsoleV2StoryWriteSend = <T>(
  write: () => Promise<T>,
) => Promise<T>;
export type ConsoleV2StoryWriteTask<T> = (
  sendV2StoryWrite: ConsoleV2StoryWriteSend,
  v1StoryRequestFollowedV2Write: () => boolean,
) => Promise<T>;
export type ConsoleV2StoryWriteTurn = {
  runV2StoryWrite: <T>(task: ConsoleV2StoryWriteTask<T>) => Promise<T>;
  runV1StoryRequest: (handle: (release: () => void) => void) => void;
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

const DEFAULT_UNANSWERED_WRITE_SETTLE_MILLISECONDS = 15_000;
type PendingV2StoryWrite = {
  task: ConsoleV2StoryWriteTask<unknown>;
  resolve(value: unknown): void;
  reject: (error: Error) => void;
  waiting: boolean;
  timer?: ReturnType<typeof setTimeout>;
};
type SentWrite = {
  determined: boolean;
  lostAt: number[];
  timer?: ReturnType<typeof setTimeout>;
};

export const createConsoleV2StoryWriteTurn = (input: {
  v2WaitLimitMilliseconds?: number;
  unansweredWriteSettleMilliseconds?: number;
  logError: (error: unknown) => void;
}): ConsoleV2StoryWriteTurn => {
  const waitLimit = input.v2WaitLimitMilliseconds ?? 15_000;
  const settleLimit =
    input.unansweredWriteSettleMilliseconds ??
    DEFAULT_UNANSWERED_WRITE_SETTLE_MILLISECONDS;
  let v1InFlight = 0;
  let v1ArrivalCount = 0;
  let v1AdmissionCount = 0;
  let v2Running = false;
  const sentWrites = new Set<SentWrite>();
  const pendingV1: Array<(release: () => void) => void> = [];
  const pendingV2: PendingV2StoryWrite[] = [];
  let scheduleQueued = false;

  const hasUndeterminedWrite = (): boolean =>
    [...sentWrites].some((write) => !write.determined);
  const admitV1 = (handle: (release: () => void) => void): void => {
    v1InFlight += 1;
    v1AdmissionCount += 1;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      v1InFlight -= 1;
      schedule();
    };
    try {
      handle(release);
    } catch (error) {
      release();
      throw error;
    }
  };
  const admitPendingV1 = (): void => {
    if (hasUndeterminedWrite()) return;
    while (pendingV1.length > 0) {
      const next = pendingV1.shift();
      if (next !== undefined) admitV1(next);
    }
  };
  const scheduleNow = (): void => {
    if (
      v2Running ||
      hasUndeterminedWrite() ||
      v1InFlight > 0 ||
      pendingV1.length > 0
    )
      return;
    const request = pendingV2.shift();
    if (request === undefined) return;
    request.waiting = false;
    if (request.timer !== undefined) clearTimeout(request.timer);
    v2Running = true;
    void runTask(request.task)
      .then(
        (value) => request.resolve(value),
        (error: unknown) => {
          if (error instanceof ConsoleV2StoryWriteOvertakenByV1Error) {
            request.waiting = true;
            pendingV2.unshift(request);
            return;
          }
          request.reject(
            error instanceof Error
              ? error
              : new Error('V2 story write failed', { cause: error }),
          );
        },
      )
      .finally(() => {
        v2Running = false;
        if (request.waiting)
          request.timer = setTimeout(() => {
            if (!request.waiting) return;
            request.waiting = false;
            const index = pendingV2.indexOf(request);
            if (index >= 0) pendingV2.splice(index, 1);
            request.reject(
              v1InFlight > 0 || pendingV1.length > 0
                ? new V1StoryRequestInProgressError()
                : new V2StoryWriteWaitLimitError(),
            );
          }, waitLimit);
        schedule();
      })
      .catch(input.logError);
  };
  const schedule = (): void => {
    if (scheduleQueued) return;
    scheduleQueued = true;
    void Promise.resolve().then(() => {
      scheduleQueued = false;
      scheduleNow();
    });
  };
  const determine = (write: SentWrite, beforeAdmission: () => void): void => {
    write.determined = true;
    if (write.timer !== undefined) {
      clearTimeout(write.timer);
      write.timer = undefined;
    }
    beforeAdmission();
    if (!hasUndeterminedWrite()) {
      admitPendingV1();
      schedule();
    }
  };
  const runTask = async <T>(task: ConsoleV2StoryWriteTask<T>): Promise<T> => {
    const startArrivalCount = v1ArrivalCount;
    let lastSentWrite: SentWrite | undefined;
    let lastDeterminedAdmissionCount: number | undefined;
    const followed = (): boolean =>
      lastDeterminedAdmissionCount !== undefined &&
      v1AdmissionCount > lastDeterminedAdmissionCount;
    const recordIfLastWrite = (sent: SentWrite) => (): void => {
      if (lastSentWrite === sent)
        lastDeterminedAdmissionCount = v1AdmissionCount;
    };
    const send: ConsoleV2StoryWriteSend = async <R>(
      write: () => Promise<R>,
    ): Promise<R> => {
      if (v1ArrivalCount !== startArrivalCount)
        throw new ConsoleV2StoryWriteOvertakenByV1Error();
      const sent: SentWrite = { determined: false, lostAt: [] };
      lastSentWrite = sent;
      sentWrites.add(sent);
      const sentAt = Date.now();
      const settleLostWrite = (): void => {
        if (sent.lostAt.length === 0 || sent.determined) return;
        determine(sent, recordIfLastWrite(sent));
      };
      sent.timer = setTimeout(settleLostWrite, settleLimit);
      const onSettled = (): void => {
        if (sent.lostAt.length === 0) {
          determine(sent, recordIfLastWrite(sent));
          return;
        }
        settleLostWrite();
      };
      const result = observeGithubRequestConnectionLoss(
        (at) => {
          sent.lostAt.push(at);
          if (Date.now() >= sentAt + settleLimit) settleLostWrite();
        },
        () => Promise.resolve().then(write),
      );
      void result.then(onSettled, onSettled);
      return result;
    };
    return task(send, followed);
  };
  return {
    runV2StoryWrite: <T>(task: ConsoleV2StoryWriteTask<T>) =>
      new Promise<T>((resolve, reject) => {
        const request: PendingV2StoryWrite = {
          task,
          resolve,
          reject,
          waiting: true,
        };
        request.timer = setTimeout(() => {
          if (!request.waiting) return;
          request.waiting = false;
          const index = pendingV2.indexOf(request);
          if (index >= 0) pendingV2.splice(index, 1);
          reject(
            v1InFlight > 0 || pendingV1.length > 0
              ? new V1StoryRequestInProgressError()
              : new V2StoryWriteWaitLimitError(),
          );
        }, waitLimit);
        pendingV2.push(request);
        schedule();
      }),
    runV1StoryRequest: (handle) => {
      v1ArrivalCount += 1;
      if (hasUndeterminedWrite()) pendingV1.push(handle);
      else admitV1(handle);
    },
  };
};

export const consoleV2StoryWriteTurn = createConsoleV2StoryWriteTurn({
  v2WaitLimitMilliseconds: 15_000,
  logError: (error) => console.error(error),
});
export const runConsoleV2StoryWriteExclusively =
  consoleV2StoryWriteTurn.runV2StoryWrite;
