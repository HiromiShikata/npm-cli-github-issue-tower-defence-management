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

  it('does not reject a started V2 write when the V1 wait limit elapses', async () => {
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

      await flushMicrotasks();
      expect(events).toEqual(['v2:start']);
      jest.advanceTimersByTime(15_000);
      expect(events).toEqual(['v2:start']);

      write.resolve();
      await flushMicrotasks();
      await expect(v2Write).resolves.toBeUndefined();
      expect(events).toEqual(['v2:start', 'v2:end']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('restarts from the read when V1 starts between the read and send', async () => {
    const turn = createConsoleV2StoryWriteTurn({
      v1AnswerLimitMilliseconds: 60_000,
      v2WaitLimitMilliseconds: 15_000,
      logError: jest.fn(),
    });
    const writtenStories: string[][] = [];
    let liveStories = ['initial'];
    let releaseV1: () => void = () => undefined;
    let readCount = 0;
    const v2Write = turn.runV2StoryWrite(async (send) => {
      readCount += 1;
      const stories = [...liveStories, `read-${readCount}`];
      if (readCount === 1) {
        turn.runV1StoryRequest((release) => {
          releaseV1 = release;
          liveStories = ['v1-change'];
        });
      }
      await send(async () => {
        writtenStories.push(stories);
      });
    });

    await flushMicrotasks();
    expect(writtenStories).toEqual([]);
    expect(readCount).toBe(1);
    releaseV1();
    await v2Write;

    expect(readCount).toBe(2);
    expect(writtenStories).toEqual([['v1-change', 'read-2']]);
  });

  it('calls V1 immediately when it arrives during the first V2 read', async () => {
    const turn = createConsoleV2StoryWriteTurn({
      v1AnswerLimitMilliseconds: 60_000,
      v2WaitLimitMilliseconds: 15_000,
      logError: jest.fn(),
    });
    const readGate = deferred<void>();
    const v1Handler = jest.fn();
    const v2Write = turn.runV2StoryWrite(async () => {
      await readGate.promise;
    });

    turn.runV1StoryRequest((release) => {
      v1Handler();
      release();
    });
    expect(v1Handler).toHaveBeenCalledTimes(1);
    readGate.resolve();
    await v2Write;
  });

  it('waits at most 10 seconds for V1 while a V2 send is in flight', async () => {
    jest.useFakeTimers();
    try {
      const write = deferred<void>();
      const turn = createConsoleV2StoryWriteTurn({
        v1AnswerLimitMilliseconds: 60_000,
        v1WaitForSendLimitMilliseconds: 10_000,
        v2WaitLimitMilliseconds: 15_000,
        logError: jest.fn(),
      });
      const v2Write = turn.runV2StoryWrite(async (send) => {
        await send(() => write.promise);
      });
      await flushMicrotasks();

      const v1Handler = jest.fn((release: () => void) => release());
      turn.runV1StoryRequest(v1Handler);
      expect(v1Handler).not.toHaveBeenCalled();
      jest.advanceTimersByTime(9_999);
      expect(v1Handler).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      expect(v1Handler).toHaveBeenCalledTimes(1);

      write.resolve();
      await v2Write;
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects a story write that is still waiting at the wait limit', async () => {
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
      await expect(second).rejects.toMatchObject({
        name: 'V2StoryWriteWaitLimitError',
      });
      expect(events).toEqual(['first:start']);

      firstGate.resolve();
      await flushMicrotasks();

      await expect(first).resolves.toBe('first');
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

  it.each([
    { admittedDuringWrite: false, followed: true },
    { admittedDuringWrite: true, followed: false },
  ])(
    'reports a V1 story request as following the write: admitted during write $admittedDuringWrite',
    async ({ admittedDuringWrite, followed }) => {
      jest.useFakeTimers();
      try {
        const write = deferred<void>();
        const turn = createConsoleV2StoryWriteTurn({
          v1AnswerLimitMilliseconds: 60_000,
          logError: jest.fn(),
        });
        const admitV1 = (): void =>
          turn.runV1StoryRequest((release) => release());
        const task = turn.runV2StoryWrite(
          async (sendV2StoryWrite, v1StoryRequestFollowedV2Write) => {
            await sendV2StoryWrite(() => write.promise);
            if (!admittedDuringWrite) admitV1();
            return v1StoryRequestFollowedV2Write();
          },
        );

        await flushMicrotasks();
        if (admittedDuringWrite) {
          admitV1();
          jest.advanceTimersByTime(10_000);
        }
        write.resolve();

        await expect(task).resolves.toBe(followed);
      } finally {
        jest.useRealTimers();
      }
    },
  );
});
