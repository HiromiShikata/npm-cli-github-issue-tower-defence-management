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
