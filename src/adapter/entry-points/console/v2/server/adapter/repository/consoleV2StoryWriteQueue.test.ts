import { reportGithubRequestConnectionLost } from '../../../../../../repositories/githubRequestConnectionLossObserver';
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
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
};

describe('runConsoleV2StoryWriteExclusively', () => {
  afterEach(() => jest.useRealTimers());

  it('rejects a V2 story write without writing while a V1 story request is in flight', async () => {
    jest.useFakeTimers();
    const turn = createConsoleV2StoryWriteTurn({
      v2WaitLimitMilliseconds: 15_000,
      logError: jest.fn(),
    });
    const releaseV1 = deferred<void>();
    turn.runV1StoryRequest((release) => {
      void releaseV1.promise.then(release);
    });
    const write = jest.fn(async () => undefined);
    const result = turn.runV2StoryWrite(async (send) => send(write));

    await flushMicrotasks();
    jest.advanceTimersByTime(15_000);

    await expect(result).rejects.toMatchObject({
      name: 'V1StoryRequestInProgressError',
    });
    expect(write).not.toHaveBeenCalled();
    releaseV1.resolve();
  });

  it('does not release a V1 request until a started V2 write settles', async () => {
    jest.useFakeTimers();
    const write = deferred<void>();
    const turn = createConsoleV2StoryWriteTurn({
      v2WaitLimitMilliseconds: 15_000,
      logError: jest.fn(),
    });
    const v1Handler = jest.fn((release: () => void) => {
      void write.promise.then(release);
    });
    const v2Write = turn.runV2StoryWrite(async (send) =>
      send(() => write.promise),
    );

    await flushMicrotasks();
    turn.runV1StoryRequest(v1Handler);
    jest.advanceTimersByTime(60_000);
    expect(v1Handler).not.toHaveBeenCalled();

    write.resolve();
    await v2Write;
    await flushMicrotasks();
    expect(v1Handler).toHaveBeenCalledTimes(1);
  });

  it('admits V1 synchronously when no V2 write is undetermined', () => {
    const turn = createConsoleV2StoryWriteTurn({ logError: jest.fn() });
    const v1Handler = jest.fn((release: () => void) => release());

    turn.runV1StoryRequest(v1Handler);

    expect(v1Handler).toHaveBeenCalledTimes(1);
  });

  it.each([{ order: 'V1 first' }, { order: 'V2 first' }])(
    'keeps both whole-list changes when $order replaces the story list',
    async ({ order }) => {
      const turn = createConsoleV2StoryWriteTurn({ logError: jest.fn() });
      let stories = ['initial'];
      const applyV1 = (): void => {
        turn.runV1StoryRequest((release) => {
          stories = [...stories, 'v1-change'];
          release();
        });
      };
      const applyV2 = async (): Promise<void> => {
        await turn.runV2StoryWrite(async (send) => {
          const readStories = [...stories];
          await send(async () => {
            stories = [...readStories, 'v2-change'];
          });
        });
      };

      if (order === 'V1 first') {
        applyV1();
        await applyV2();
      } else {
        await applyV2();
        applyV1();
      }

      expect(stories).toEqual(
        expect.arrayContaining(['initial', 'v1-change', 'v2-change']),
      );
    },
  );

  it('admits all waiting V1 requests in arrival order after a V2 write settles', async () => {
    const write = deferred<void>();
    const turn = createConsoleV2StoryWriteTurn({ logError: jest.fn() });
    const events: string[] = [];
    const v2Write = turn.runV2StoryWrite(async (send) =>
      send(() => write.promise),
    );

    await flushMicrotasks();
    for (const name of ['first', 'second', 'third']) {
      turn.runV1StoryRequest((release) => {
        events.push(`${name}:start`);
        release();
      });
    }
    expect(events).toEqual([]);

    write.resolve();
    await v2Write;
    await flushMicrotasks();
    expect(events).toEqual(['first:start', 'second:start', 'third:start']);
  });

  it('does not start a V2 task while a V1 request is processing or waiting', async () => {
    const turn = createConsoleV2StoryWriteTurn({
      v2WaitLimitMilliseconds: 15_000,
      logError: jest.fn(),
    });
    const releaseV1 = deferred<void>();
    const starts: string[] = [];
    turn.runV1StoryRequest((release) => {
      starts.push('v1:processing');
      void releaseV1.promise.then(release);
    });
    const first = turn.runV2StoryWrite(async () => {
      starts.push('v2:first');
    });
    await flushMicrotasks();
    expect(starts).toEqual(['v1:processing']);
    releaseV1.resolve();
    await first;
    expect(starts).toEqual(['v1:processing', 'v2:first']);
  });

  it('restarts from the read when V1 arrives between the read and send', async () => {
    const turn = createConsoleV2StoryWriteTurn({ logError: jest.fn() });
    const writtenStories: string[][] = [];
    let liveStories = ['initial'];
    let releaseV1: () => void = () => undefined;
    let readCount = 0;
    const v2Write = turn.runV2StoryWrite(async (send) => {
      readCount += 1;
      const stories = [...liveStories, `v2-read-${readCount}`];
      if (readCount === 1) {
        turn.runV1StoryRequest((release) => {
          liveStories = [...liveStories, 'v1-change'];
          releaseV1 = release;
        });
      }
      await send(async () => {
        writtenStories.push(stories);
      });
    });

    await flushMicrotasks();
    expect(writtenStories).toEqual([]);
    releaseV1();
    await v2Write;

    expect(readCount).toBe(2);
    expect(writtenStories).toEqual([['initial', 'v1-change', 'v2-read-2']]);
  });

  it('waits fifteen seconds after the latest lost send attempt before admitting V1', async () => {
    jest.useFakeTimers();
    const turn = createConsoleV2StoryWriteTurn({ logError: jest.fn() });
    const v1Handler = jest.fn((release: () => void) => release());
    const loss = new Error('connection lost');
    const sentAt = Date.now();
    const v2Write = turn.runV2StoryWrite(async (send) =>
      send(async () => {
        reportGithubRequestConnectionLost(sentAt);
        throw loss;
      }),
    );

    await expect(v2Write).rejects.toBe(loss);
    turn.runV1StoryRequest(v1Handler);
    expect(v1Handler).not.toHaveBeenCalled();
    jest.advanceTimersByTime(14_999);
    expect(v1Handler).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(v1Handler).toHaveBeenCalledTimes(1);
  });

  it('releases a queued V1 request exactly fifteen seconds after a lost V2 send that never answers', async () => {
    jest.useFakeTimers();
    const neverAnswers = deferred<void>();
    const sendStarted = deferred<void>();
    const turn = createConsoleV2StoryWriteTurn({ logError: jest.fn() });
    const v1Handler = jest.fn((release: () => void) => release());
    const v2Write = turn.runV2StoryWrite(async (send) => {
      sendStarted.resolve();
      await send(async () => {
        reportGithubRequestConnectionLost(Date.now());
        await neverAnswers.promise;
      });
    });

    await sendStarted.promise;
    await flushMicrotasks();
    turn.runV1StoryRequest(v1Handler);
    jest.advanceTimersByTime(14_999);
    expect(v1Handler).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(v1Handler).toHaveBeenCalledTimes(1);

    neverAnswers.resolve();
    await v2Write;
  });

  it('releases a V1 request fifteen seconds after a lost V2 send even when the response arrives later', async () => {
    jest.useFakeTimers();
    const answersLater = deferred<void>();
    const sendStarted = deferred<void>();
    const turn = createConsoleV2StoryWriteTurn({ logError: jest.fn() });
    const v1Handler = jest.fn((release: () => void) => release());
    const v2Write = turn.runV2StoryWrite(async (send) => {
      sendStarted.resolve();
      await send(async () => {
        reportGithubRequestConnectionLost(Date.now());
        await answersLater.promise;
      });
    });

    await sendStarted.promise;
    await flushMicrotasks();
    turn.runV1StoryRequest(v1Handler);
    jest.advanceTimersByTime(14_999);
    expect(v1Handler).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(v1Handler).toHaveBeenCalledTimes(1);

    answersLater.resolve();
    await v2Write;
  });

  it('releases a V1 request when the V2 response arrives before fifteen seconds', async () => {
    jest.useFakeTimers();
    const response = deferred<void>();
    const sendStarted = deferred<void>();
    const turn = createConsoleV2StoryWriteTurn({ logError: jest.fn() });
    const v1Handler = jest.fn((release: () => void) => release());
    const v2Write = turn.runV2StoryWrite(async (send) => {
      sendStarted.resolve();
      await send(() => response.promise);
    });

    await sendStarted.promise;
    await flushMicrotasks();
    turn.runV1StoryRequest(v1Handler);
    jest.advanceTimersByTime(4_999);
    expect(v1Handler).not.toHaveBeenCalled();
    response.resolve();
    await flushMicrotasks();
    expect(v1Handler).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(10_001);
    expect(v1Handler).toHaveBeenCalledTimes(1);

    await v2Write;
  });

  it('waits for every overlapping lost write before admitting V1 or starting another V2 task', async () => {
    jest.useFakeTimers();
    const turn = createConsoleV2StoryWriteTurn({
      v2WaitLimitMilliseconds: 60_000,
      logError: jest.fn(),
    });
    const firstWrite = deferred<void>();
    const secondWrite = deferred<void>();
    const loss = new Error('connection lost');
    const firstSentAt = Date.now();
    const secondSentAt = firstSentAt + 1_000;
    const v1Handler = jest.fn((release: () => void) => release());
    const firstTask = turn.runV2StoryWrite(async (send) => {
      const first = send(async () => {
        reportGithubRequestConnectionLost(firstSentAt);
        await firstWrite.promise;
        throw loss;
      });
      jest.advanceTimersByTime(1_000);
      const second = send(async () => {
        reportGithubRequestConnectionLost(secondSentAt);
        await secondWrite.promise;
        throw loss;
      });
      await Promise.allSettled([first, second]);
    });
    await flushMicrotasks();
    firstWrite.resolve();
    secondWrite.resolve();
    await firstTask;

    const secondTaskStarted = jest.fn();
    const secondTask = turn.runV2StoryWrite(async () => {
      secondTaskStarted();
    });
    turn.runV1StoryRequest(v1Handler);
    jest.advanceTimersByTime(14_000);
    expect(v1Handler).not.toHaveBeenCalled();
    expect(secondTaskStarted).not.toHaveBeenCalled();
    jest.advanceTimersByTime(999);
    expect(v1Handler).not.toHaveBeenCalled();
    expect(secondTaskStarted).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    await secondTask;
    expect(v1Handler).toHaveBeenCalledTimes(1);
    expect(secondTaskStarted).toHaveBeenCalledTimes(1);
  });

  it('keeps V1 in the list when a lost V2 request is applied late by the server', async () => {
    jest.useFakeTimers();
    const turn = createConsoleV2StoryWriteTurn({ logError: jest.fn() });
    let stories = ['initial'];
    const sentAt = Date.now();
    const v2Write = turn.runV2StoryWrite(async (send) =>
      send(async () => {
        reportGithubRequestConnectionLost(sentAt);
        setTimeout(() => {
          stories = ['initial', 'v2-change'];
        }, 10_000);
        throw new Error('connection lost');
      }),
    );
    await expect(v2Write).rejects.toThrow('connection lost');
    turn.runV1StoryRequest((release) => {
      stories = ['initial', 'v1-change'];
      release();
    });
    jest.advanceTimersByTime(10_000);
    expect(stories).toEqual(['initial', 'v2-change']);
    jest.advanceTimersByTime(5_000);
    expect(stories).toEqual(['initial', 'v1-change']);
  });

  it('rejects a story write that is still waiting at the wait limit', async () => {
    jest.useFakeTimers();
    const firstGate = deferred<void>();
    const first = runConsoleV2StoryWriteExclusively(async () => {
      await firstGate.promise;
      return 'first';
    });
    const second = runConsoleV2StoryWriteExclusively(async () => 'second');
    await flushMicrotasks();
    jest.advanceTimersByTime(15_000);
    await expect(second).rejects.toMatchObject({
      name: 'V2StoryWriteWaitLimitError',
    });
    firstGate.resolve();
    await expect(first).resolves.toBe('first');
  });

  it.each([
    { admittedDuringWrite: false, followed: true },
    { admittedDuringWrite: true, followed: true },
  ])(
    'reports whether a V1 story request followed the determined write: $admittedDuringWrite',
    async ({ admittedDuringWrite, followed }) => {
      const write = deferred<void>();
      const turn = createConsoleV2StoryWriteTurn({ logError: jest.fn() });
      const task = turn.runV2StoryWrite(
        async (sendV2StoryWrite, v1StoryRequestFollowedV2Write) => {
          const result = sendV2StoryWrite(() => write.promise);
          if (admittedDuringWrite)
            turn.runV1StoryRequest((release) => release());
          await result;
          await flushMicrotasks();
          if (!admittedDuringWrite)
            turn.runV1StoryRequest((release) => release());
          return v1StoryRequestFollowedV2Write();
        },
      );
      await flushMicrotasks();
      write.resolve();
      await expect(task).resolves.toBe(followed);
    },
  );
});
