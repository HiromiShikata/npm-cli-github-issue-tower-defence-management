import { createConsoleListsRewriteQueue } from './consoleListsRewriteQueue';

describe('console lists rewrite queue', () => {
  it('coalesces waiting changes per board without losing changes after a write starts', async () => {
    const cases = [
      {
        name: 'coalesces changes that arrive while a rewrite is waiting',
        boards: ['acme'],
        waitingChanges: 3,
        changeAfterStart: false,
        expectedCalls: { acme: 2 },
      },
      {
        name: 'does not coalesce across boards',
        boards: ['acme', 'globex'],
        waitingChanges: 3,
        changeAfterStart: false,
        expectedCalls: { acme: 2, globex: 2 },
      },
      {
        name: 'a change arriving after the write started is not merged into it',
        boards: ['acme'],
        waitingChanges: 1,
        changeAfterStart: true,
        expectedCalls: { acme: 1 + 1 + 1 },
      },
    ];
    const actual = [];
    const expected = [];
    for (const scenario of cases) {
      const releases = new Map<string, () => void>();
      const starts = new Map<string, () => void>();
      const started = scenario.boards.map(
        (board) =>
          new Promise<void>((resolve) => {
            starts.set(board, resolve);
          }),
      );
      let releaseSecond = () => {};
      let signalSecond = () => {};
      const secondStarted = new Promise<void>((resolve) => {
        signalSecond = resolve;
      });
      const calls = new Map<string, number>();
      const changes = new Map<string, number>();
      const writtenChanges = new Map<string, number>();
      const rewriteLists = jest.fn<Promise<'wrote' | 'skipped'>, [string]>(
        async (board) => {
          const count = (calls.get(board) ?? 0) + 1;
          calls.set(board, count);
          writtenChanges.set(board, changes.get(board) ?? 0);
          if (count === 1) {
            await new Promise<void>((resolve) => {
              releases.set(board, resolve);
              starts.get(board)?.();
            });
          } else if (scenario.changeAfterStart && count === 2) {
            await new Promise<void>((resolve) => {
              releaseSecond = resolve;
              signalSecond();
            });
          }
          return count === 1 ? 'wrote' : 'skipped';
        },
      );
      const queue = createConsoleListsRewriteQueue(rewriteLists, {
        log: jest.fn(),
      });
      const promises = scenario.boards.map((board) => queue.rewrite(board));
      await Promise.all(started);
      for (const board of scenario.boards) {
        for (let change = 1; change <= scenario.waitingChanges; change++) {
          changes.set(board, change);
          promises.push(queue.rewrite(board));
        }
      }
      for (const release of releases.values()) release();
      if (scenario.changeAfterStart) {
        await secondStarted;
        changes.set('acme', scenario.waitingChanges + 1);
        promises.push(queue.rewrite('acme'));
        releaseSecond();
      }
      const results = await Promise.all(promises);
      actual.push({
        name: scenario.name,
        calls: Object.fromEntries(calls),
        allResolved: results.every(
          (result) => result === 'wrote' || result === 'skipped',
        ),
        writtenChanges: Object.fromEntries(writtenChanges),
      });
      expected.push({
        name: scenario.name,
        calls: scenario.expectedCalls,
        allResolved: true,
        writtenChanges: Object.fromEntries(changes),
      });
    }
    expect(actual).toEqual(expected);
  });

  it('serializes each project, continues after rejection, and tracks the latest result', async () => {
    let releaseFirst: (() => void) | undefined;
    const calls: string[] = [];
    const rewriteLists = jest
      .fn<Promise<'wrote' | 'skipped'>, [string]>()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            releaseFirst = () => reject(new Error('rewrite failed'));
          }),
      )
      .mockResolvedValueOnce('wrote')
      .mockResolvedValueOnce('skipped');
    const queue = createConsoleListsRewriteQueue(async (pjcode) => {
      calls.push(pjcode);
      return rewriteLists(pjcode);
    });

    const first = queue.rewrite('acme');
    const second = queue.rewrite('acme');
    const other = queue.rewrite('globex');
    await new Promise((resolve) => setImmediate(resolve));
    expect(rewriteLists).toHaveBeenCalledWith('globex');
    releaseFirst?.();

    await expect(first).rejects.toThrow('rewrite failed');
    await expect(second).resolves.toBe('skipped');
    await expect(other).resolves.toBe('wrote');
    expect(calls).toEqual(['acme', 'globex', 'acme']);
    expect(queue.hasFailedRewrite('acme')).toBe(false);
    expect(queue.hasFailedRewrite('globex')).toBe(false);
  });

  it('keeps projects independent while one project rewrite is pending', async () => {
    let release: (() => void) | undefined;
    const rewriteLists = jest
      .fn<Promise<'wrote' | 'skipped'>, [string]>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve('wrote');
          }),
      )
      .mockResolvedValueOnce('wrote');
    const queue = createConsoleListsRewriteQueue(rewriteLists);

    const first = queue.rewrite('acme');
    const other = queue.rewrite('globex');
    await expect(other).resolves.toBe('wrote');
    expect(rewriteLists).toHaveBeenCalledTimes(2);
    release?.();
    await expect(first).resolves.toBe('wrote');
  });

  it('reports a failed latest rewrite until a later rewrite resolves', async () => {
    const rewriteLists = jest
      .fn<Promise<'wrote' | 'skipped'>, [string]>()
      .mockRejectedValueOnce(new Error('failed'))
      .mockResolvedValueOnce('wrote');
    const queue = createConsoleListsRewriteQueue(rewriteLists);

    await expect(queue.rewrite('acme')).rejects.toThrow('failed');
    expect(queue.hasFailedRewrite('acme')).toBe(true);
    await expect(queue.rewrite('acme')).resolves.toBe('wrote');
    expect(queue.hasFailedRewrite('acme')).toBe(false);
  });
});

describe('automatic list rewrite retries', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('does not rewrite again after success', async () => {
    const rewrite = jest.fn().mockResolvedValue('wrote');
    const queue = createConsoleListsRewriteQueue(rewrite);
    await queue.rewrite('acme');
    await jest.advanceTimersByTimeAsync(10000);
    expect(rewrite).toHaveBeenCalledTimes(1);
  });

  it('retries failures with increasing delays capped at three seconds', async () => {
    const rewrite = jest.fn().mockRejectedValue(new Error('failure'));
    const queue = createConsoleListsRewriteQueue(rewrite);
    await expect(queue.rewrite('acme')).rejects.toThrow('failure');
    for (const [delay, count] of [
      [1000, 2],
      [2000, 3],
      [3000, 4],
      [3000, 5],
    ]) {
      await jest.advanceTimersByTimeAsync(delay - 1);
      expect(rewrite).toHaveBeenCalledTimes(count - 1);
      await jest.advanceTimersByTimeAsync(1);
      expect(rewrite).toHaveBeenCalledTimes(count);
    }
  });

  it('reserves at most one retry per board after multiple failures', async () => {
    const rewrite = jest.fn().mockRejectedValue(new Error('failure'));
    const queue = createConsoleListsRewriteQueue(rewrite);
    await expect(queue.rewrite('acme')).rejects.toThrow('failure');
    await expect(queue.rewrite('acme')).rejects.toThrow('failure');
    await jest.advanceTimersByTimeAsync(1000);
    expect(rewrite).toHaveBeenCalledTimes(3);
  });

  it('clears the pending retry after a successful rewrite', async () => {
    const rewrite = jest
      .fn()
      .mockRejectedValueOnce(new Error('failure'))
      .mockResolvedValue('wrote');
    const queue = createConsoleListsRewriteQueue(rewrite);
    await expect(queue.rewrite('acme')).rejects.toThrow('failure');
    await queue.rewrite('acme');
    await jest.advanceTimersByTimeAsync(10000);
    expect(rewrite).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['acme', 'first failure token=secret-value'],
    ['globex', 'second failure token=secret-value'],
  ])('logs the board and redacted reason for %s', async (board, reason) => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    const rewrite = jest.fn().mockRejectedValue(new Error(reason));
    const queue = createConsoleListsRewriteQueue(rewrite);
    await expect(queue.rewrite(board)).rejects.toThrow(reason);
    await jest.advanceTimersByTimeAsync(1000);
    const calls = [...error.mock.calls, ...log.mock.calls];
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      const message = call.map(String).join(' ');
      expect(message).toContain(board);
      expect(message).toContain(reason.split(' token=')[0]);
      expect(message).not.toContain('secret-value');
    }
  });
});
