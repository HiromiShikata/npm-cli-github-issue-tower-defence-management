import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFileRateLimitWriteQueue } from '../../repositories/issue/rateLimitWriteQueue';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import { createConsolePressedOperationQueue } from './consolePressedOperationQueue';

const resetAt = '2026-12-29T00:01:00.000Z';
const first = { actionId: 'comment', acceptsInProgress: true };
const second = {
  actionId: 'close',
  acceptsInProgress: true,
  predecessorActionId: 'comment',
};

const deferred = () => {
  let resolve = () => {};
  let reject = (_error: Error) => {};
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return {
    promise,
    resolve: () => resolve(),
    reject: (error: Error) => reject(error),
  };
};

describe('pressed operation predecessor ordering', () => {
  let directory: string;
  let now: Date;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'predecessor-order-'));
    now = new Date('2026-12-29T00:00:00.000Z');
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('waits for the predecessor write to finish before dispatching the successor', async () => {
    const gate = deferred();
    const writes: string[] = [];
    const queue = createConsolePressedOperationQueue({
      queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
      now: () => now,
      log: () => {},
      dispatch: async (path) => {
        if (path === '/api/comment') {
          return {
            statusCode: 200,
            body: { state: 'in_progress', actionId: 'comment' },
            backgroundTask: gate.promise.then(() => {
              writes.push('comment');
            }),
          };
        }
        writes.push('close');
        return { statusCode: 200, body: { ok: true } };
      },
    });
    const accepted = await queue.run('/api/comment', first);
    const successor = await queue.run('/api/triage', second);
    const beforeCompletion = [...writes];
    gate.resolve();
    await accepted.backgroundTask;
    await successor.backgroundTask;
    await queue.resend();
    expect(beforeCompletion).toEqual([]);
    expect(writes).toEqual(['comment', 'close']);
  });

  it('dispatches the third write promptly after the second write completes', async () => {
    jest.useFakeTimers();
    try {
      const firstGate = deferred();
      const secondGate = deferred();
      const writes: string[] = [];
      const queue = createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
        now: () => now,
        log: () => {},
        dispatch: async (path) => {
          writes.push(path);
          if (path === '/api/comment')
            return {
              statusCode: 200,
              body: { state: 'in_progress', actionId: 'comment' },
              backgroundTask: firstGate.promise,
            };
          if (path === '/api/triage')
            return {
              statusCode: 200,
              body: { state: 'in_progress', actionId: 'close' },
              backgroundTask: secondGate.promise,
            };
          return { statusCode: 200, body: { ok: true } };
        },
      });
      const accepted = await queue.run('/api/comment', first);
      const successor = await queue.run('/api/triage', second);
      await queue.run('/api/third', {
        actionId: 'third',
        acceptsInProgress: true,
        predecessorActionId: 'close',
      });
      expect(writes).toEqual(['/api/comment']);
      firstGate.resolve();
      await accepted.backgroundTask;
      await jest.advanceTimersByTimeAsync(100);
      expect(writes).toEqual(['/api/comment', '/api/triage']);
      secondGate.resolve();
      await successor.backgroundTask;
      await jest.advanceTimersByTimeAsync(100);
      expect(writes).toEqual(['/api/comment', '/api/triage', '/api/third']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the successor behind a rate-limited predecessor until replay succeeds', async () => {
    const writes: string[] = [];
    let limited = true;
    const queue = createConsolePressedOperationQueue({
      queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
      now: () => now,
      log: () => {},
      dispatch: async (path) => {
        if (path === '/api/comment' && limited)
          throw new GitHubRateLimitError('exhausted', resetAt);
        writes.push(path);
        return { statusCode: 200, body: { ok: true } };
      },
    });
    await queue.run('/api/comment', first);
    await queue.run('/api/triage', second);
    const beforeReset = [...writes];
    limited = false;
    now = new Date(resetAt);
    await queue.resend();
    await queue.resend();
    expect(beforeReset).toEqual([]);
    expect(writes).toEqual(['/api/comment', '/api/triage']);
  });

  it('does not dispatch a successor when its predecessor fails', async () => {
    const gate = deferred();
    const writes: string[] = [];
    const queue = createConsolePressedOperationQueue({
      queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
      now: () => now,
      log: () => {},
      dispatch: async (path) => {
        if (path === '/api/comment')
          return {
            statusCode: 200,
            body: { state: 'in_progress', actionId: 'comment' },
            backgroundTask: gate.promise,
          };
        writes.push(path);
        return { statusCode: 200, body: { ok: true } };
      },
    });
    const accepted = await queue.run('/api/comment', first);
    const successor = await queue.run('/api/triage', second);
    gate.reject(new Error('comment failed'));
    await accepted.backgroundTask?.catch(() => {});
    await successor.backgroundTask?.catch(() => {});
    await queue.resend();
    expect(writes).toEqual([]);
  });

  it('preserves ordering when a rate-limited predecessor survives restart', async () => {
    const writes: string[] = [];
    let limited = true;
    const createQueue = () =>
      createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
        now: () => now,
        log: () => {},
        dispatch: async (path) => {
          if (path === '/api/comment' && limited)
            throw new GitHubRateLimitError('exhausted', resetAt);
          writes.push(path);
          return { statusCode: 200, body: { ok: true } };
        },
      });
    const queue = createQueue();
    await queue.run('/api/comment', first);
    await queue.run('/api/triage', second);
    limited = false;
    now = new Date(resetAt);
    const restarted = createQueue();
    await restarted.resend();
    await restarted.resend();
    expect(writes).toEqual(['/api/comment', '/api/triage']);
  });

  it('dispatches an old-screen request without a predecessor independently', async () => {
    const writes: string[] = [];
    const queue = createConsolePressedOperationQueue({
      queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
      now: () => now,
      log: () => {},
      dispatch: async (path) => {
        if (path === '/api/comment')
          throw new GitHubRateLimitError('exhausted', resetAt);
        writes.push(path);
        return { statusCode: 200, body: { ok: true } };
      },
    });
    await queue.run('/api/comment', first);
    await queue.run('/api/triage', {
      actionId: 'legacy',
      acceptsInProgress: true,
    });
    expect(writes).toEqual(['/api/triage']);
  });
});
