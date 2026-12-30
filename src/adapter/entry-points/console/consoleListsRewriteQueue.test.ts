import { createConsoleListsRewriteQueue } from './consoleListsRewriteQueue';

describe('console lists rewrite queue', () => {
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
