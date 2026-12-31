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
  it('returns retryable timing control to the caller but holds the turn until the GitHub write settles', async () => {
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
      });
      const v1Request = new Promise<void>((resolve) => {
        turn.runV1StoryRequest((release) => {
          events.push('v1:start');
          resolve();
          release();
        });
      });

      await flushMicrotasks();
      jest.advanceTimersByTime(15_000);
      let v2Outcome: 'pending' | 'resolved' | 'rejected' = 'pending';
      v2Write.then(
        () => {
          v2Outcome = 'resolved';
        },
        () => {
          v2Outcome = 'rejected';
        },
      );
      await flushMicrotasks();
      expect(v2Outcome).toBe('rejected');
      expect(events).toEqual(['v2:start']);

      write.resolve();
      await v1Request;
      expect(events).toEqual(['v2:start', 'v1:start']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('starts the second story write only after the first one has finished', async () => {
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

    firstGate.resolve();

    await expect(Promise.all([first, second])).resolves.toEqual([
      'first',
      'second',
    ]);
    expect(events).toEqual([
      'first:start',
      'first:end',
      'second:start',
      'second:end',
    ]);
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
