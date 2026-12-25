import { startConsoleStatusLabelSync } from './consoleStatusLabelSync';

type Deferred = {
  promise: Promise<void>;
  resolve: () => void;
};

const createDeferred = (): Deferred => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const flushMicrotasks = () => jest.advanceTimersByTimeAsync(0);

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('startConsoleStatusLabelSync', () => {
  it('runs the first tick on start and then one tick per interval, listing targets once per tick', async () => {
    const rows: Array<{
      intervalMs: number;
      advanceMs: number[];
      expectedListCalls: number[];
      expectedRunCallsPerTarget: number[];
    }> = [
      {
        intervalMs: 1000,
        advanceMs: [0, 999, 1],
        expectedListCalls: [1, 1, 2],
        expectedRunCallsPerTarget: [1, 1, 2],
      },
      {
        intervalMs: 500,
        advanceMs: [0, 500, 500],
        expectedListCalls: [1, 2, 3],
        expectedRunCallsPerTarget: [1, 2, 3],
      },
    ];

    for (const row of rows) {
      const listTargets = jest.fn(async () => ['alpha']);
      const runForTarget = jest.fn(async (_target: string) => undefined);
      const onError = jest.fn((_target: string, _error: unknown) => undefined);
      const stop = startConsoleStatusLabelSync({
        intervalMs: row.intervalMs,
        listTargets,
        runForTarget,
        onError,
      });

      for (let step = 0; step < row.advanceMs.length; step += 1) {
        await jest.advanceTimersByTimeAsync(row.advanceMs[step]);
        expect(listTargets).toHaveBeenCalledTimes(row.expectedListCalls[step]);
        expect(runForTarget).toHaveBeenCalledTimes(
          row.expectedRunCallsPerTarget[step],
        );
      }
      expect(onError).not.toHaveBeenCalled();
      stop();
    }
  });

  it('does not start a target again while its previous run has not settled, and keeps running the other targets', async () => {
    const slowRun = createDeferred();
    const runForTarget = jest.fn((target: string) =>
      target === 'slow' ? slowRun.promise : Promise.resolve(),
    );
    const stop = startConsoleStatusLabelSync({
      intervalMs: 1000,
      listTargets: async () => ['slow', 'fast'],
      runForTarget,
      onError: () => undefined,
    });

    await flushMicrotasks();
    await jest.advanceTimersByTimeAsync(1000);
    await jest.advanceTimersByTimeAsync(1000);

    const callsFor = (target: string) =>
      runForTarget.mock.calls.filter(([called]) => called === target).length;
    expect(callsFor('slow')).toBe(1);
    expect(callsFor('fast')).toBe(3);

    slowRun.resolve();
    await flushMicrotasks();
    await jest.advanceTimersByTimeAsync(1000);
    expect(callsFor('slow')).toBe(2);
    expect(callsFor('fast')).toBe(4);
    stop();
  });

  it('reports a rejected target run to onError and keeps running the other targets on this and later ticks', async () => {
    const failure = new Error('label write failed');
    const runForTarget = jest.fn((target: string) =>
      target === 'bad' ? Promise.reject(failure) : Promise.resolve(),
    );
    const onError = jest.fn((_target: string, _error: unknown) => undefined);
    const stop = startConsoleStatusLabelSync({
      intervalMs: 1000,
      listTargets: async () => ['bad', 'good'],
      runForTarget,
      onError,
    });

    await flushMicrotasks();
    await jest.advanceTimersByTimeAsync(1000);
    await jest.advanceTimersByTimeAsync(1000);

    const callsFor = (target: string) =>
      runForTarget.mock.calls.filter(([called]) => called === target).length;
    expect(callsFor('good')).toBe(3);
    expect(callsFor('bad')).toBe(3);
    expect(onError).toHaveBeenCalledTimes(3);
    expect(onError).toHaveBeenCalledWith('bad', failure);
    stop();
  });

  it('reports a failed target listing to onError with an empty target, skips that tick without throwing, and runs on the next tick', async () => {
    const failure = new Error('list failed');
    const listTargets = jest
      .fn<Promise<readonly string[]>, []>()
      .mockRejectedValueOnce(failure)
      .mockResolvedValue(['alpha']);
    const runForTarget = jest.fn((_target: string) => Promise.resolve());
    const onError = jest.fn((_target: string, _error: unknown) => undefined);
    const stop = startConsoleStatusLabelSync({
      intervalMs: 1000,
      listTargets,
      runForTarget,
      onError,
    });

    await flushMicrotasks();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith('', failure);
    expect(runForTarget).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1000);
    expect(listTargets).toHaveBeenCalledTimes(2);
    expect(runForTarget).toHaveBeenCalledTimes(1);
    expect(runForTarget).toHaveBeenCalledWith('alpha');
    expect(onError).toHaveBeenCalledTimes(1);
    stop();
  });

  it('prevents any further tick after the returned stop function is called', async () => {
    const listTargets = jest.fn(async () => ['alpha']);
    const runForTarget = jest.fn((_target: string) => Promise.resolve());
    const stop = startConsoleStatusLabelSync({
      intervalMs: 1000,
      listTargets,
      runForTarget,
      onError: () => undefined,
    });

    await flushMicrotasks();
    expect(listTargets).toHaveBeenCalledTimes(1);

    stop();
    await jest.advanceTimersByTimeAsync(5000);
    expect(listTargets).toHaveBeenCalledTimes(1);
    expect(runForTarget).toHaveBeenCalledTimes(1);
  });

  it('does not run a target after it disappears from the listing, and runs a newly listed target on the next tick', async () => {
    const listTargets = jest
      .fn<Promise<readonly string[]>, []>()
      .mockResolvedValueOnce(['alpha', 'beta'])
      .mockResolvedValueOnce(['beta'])
      .mockResolvedValueOnce(['beta', 'gamma']);
    const runForTarget = jest.fn((_target: string) => Promise.resolve());
    const stop = startConsoleStatusLabelSync({
      intervalMs: 1000,
      listTargets,
      runForTarget,
      onError: () => undefined,
    });

    await flushMicrotasks();
    await jest.advanceTimersByTimeAsync(1000);
    await jest.advanceTimersByTimeAsync(1000);

    const calledTargets = runForTarget.mock.calls.map(([target]) => target);
    expect(calledTargets).toEqual([
      'alpha',
      'beta',
      'beta',
      'beta',
      'gamma',
    ]);
    stop();
  });
});
