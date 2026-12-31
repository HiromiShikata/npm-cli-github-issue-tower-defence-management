import {
  createConsoleV2StoryWriteTurn,
  runConsoleV2StoryWriteExclusively,
} from './consoleV2StoryWriteQueue';

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
};

const deferred = <T>(): Deferred<T> => {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const flushMicrotasks = async (): Promise<void> => {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve();
  }
};

describe('runConsoleV2StoryWriteExclusively', () => {
  it('rejects a V2 story write without writing while a V1 story request is in flight', async () => {
    jest.useFakeTimers();
    try {
      const write = deferred<void>();
      const turn = createConsoleV2StoryWriteTurn({
        v1AnswerLimitMilliseconds: 60_000,
        v2WaitLimitMilliseconds: 15_000,
        logError: jest.fn(),
      });
      const events: string[] = [];
      let releaseV1: () => void = () => undefined;
      turn.runV1StoryRequest((release) => {
        events.push('v1:start');
        releaseV1 = release;
      });
      const writeTask = jest.fn(async () => {
        events.push('v2:start');
        await write.promise;
      });
      const v2Write = turn.runV2StoryWrite(writeTask);

      await flushMicrotasks();
      jest.advanceTimersByTime(15_000);
      await expect(v2Write).rejects.toMatchObject({
        name: 'V1StoryRequestInProgressError',
      });
      expect(writeTask).not.toHaveBeenCalled();
      expect(events).toEqual(['v1:start']);

      releaseV1();
      write.resolve();
      await flushMicrotasks();
      expect(writeTask).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('lets an admitted V1 story request run while a timed-out V2 write settles', async () => {
    jest.useFakeTimers();
    try {
      const write = deferred<void>();
      const turn = createConsoleV2StoryWriteTurn({
        v1AnswerLimitMilliseconds: 60_000,
        v2WaitLimitMilliseconds: 15_000,
        logError: jest.fn(),
      });
      const events: string[] = [];
      const v2Write = turn.runV2StoryWrite(async () => {
        events.push('v2:start');
        await write.promise;
        events.push('v2:end');
      });
      turn.runV1StoryRequest((release) => {
        events.push('v1:start');
        release();
      });

      await flushMicrotasks();
      jest.advanceTimersByTime(15_000);
      await expect(v2Write).rejects.toMatchObject({
        name: 'V2StoryWriteWaitLimitError',
      });
      expect(events).toEqual(['v1:start', 'v2:start']);

      write.resolve();
      await flushMicrotasks();
      expect(events).toEqual(['v1:start', 'v2:start', 'v2:end']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not start a next story write after the current write exceeds the wait limit', async () => {
    jest.useFakeTimers();
    try {
      const events: string[] = [];
      const firstGate = deferred<void>();

      const first = runConsoleV2StoryWriteExclusively(async () => {
        events.push('first:start');
        await firstGate.promise;
        events.push('first:end');
        return 'first';
      });
      const second = runConsoleV2StoryWriteExclusively(async () => {
        events.push('second:start');
        events.push('second:end');
        return 'second';
      });

      await flushMicrotasks();
      expect(events).toEqual(['first:start']);

      jest.advanceTimersByTime(15_000);
      await expect(first).rejects.toMatchObject({
        name: 'V2StoryWriteWaitLimitError',
      });
      await expect(second).rejects.toMatchObject({
        name: 'V2StoryWriteWaitLimitError',
      });

      firstGate.resolve();
      await flushMicrotasks();

      expect(events).toEqual(['first:start', 'first:end']);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    { name: 'a failed first write', firstFails: true },
    { name: 'a successful first write', firstFails: false },
  ])('runs the next queued write after $name', async ({ firstFails }) => {
    const first = runConsoleV2StoryWriteExclusively(async () => {
      if (firstFails) throw new Error('GitHub write failed');
      return 'first';
    });
    const second = runConsoleV2StoryWriteExclusively(async () => 'second');

    if (firstFails) {
      await expect(first).rejects.toThrow('GitHub write failed');
    } else {
      await expect(first).resolves.toBe('first');
    }
    await expect(second).resolves.toBe('second');
  });
});
