import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFileRateLimitWriteQueue } from '../../repositories/issue/rateLimitWriteQueue';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import { createConsolePressedOperationQueue } from './consolePressedOperationQueue';

describe('rate-limited predecessor acceptance', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'acceptance-'));
  });
  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  const setup = (directory: string) => {
    let now = new Date('2026-12-29T00:00:00.000Z');
    const resetAt = '2026-12-29T00:01:00.000Z';
    let failReplay = false;
    const dependentWrite = jest.fn();
    const queue = createConsolePressedOperationQueue({
      queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
      now: () => now,
      log: () => {},
      dispatch: async (path) => {
        if (path === '/api/comment') {
          if (failReplay) throw new Error('comment failed');
          throw new GitHubRateLimitError('exhausted', resetAt);
        }
        dependentWrite();
        return { statusCode: 200, body: { ok: true } };
      },
    });
    return {
      queue,
      dependentWrite,
      replay: async () => {
        failReplay = true;
        now = new Date(resetAt);
        await queue.resend();
      },
    };
  };

  it('accepts a dependent queued behind a rate-limited predecessor', async () => {
    const { queue } = setup(directory);
    await queue.run('/api/comment', {
      actionId: 'comment',
      acceptsInProgress: true,
    });
    const result = await queue.run('/api/triage', {
      actionId: 'close',
      acceptsInProgress: true,
      predecessorActionId: 'comment',
    });
    expect(result.body).toMatchObject({
      ok: true,
      state: 'in_progress',
      actionId: 'close',
    });
  });

  it('reports failure without dispatching a dependent when replay fails', async () => {
    const { queue, dependentWrite, replay } = setup(directory);
    await queue.run('/api/comment', {
      actionId: 'comment',
      acceptsInProgress: true,
    });
    await queue.run('/api/triage', {
      actionId: 'close',
      acceptsInProgress: true,
      predecessorActionId: 'comment',
    });
    await replay();
    await queue.resend();
    expect(dependentWrite).not.toHaveBeenCalled();
    expect(queue.status('close')?.body).toMatchObject({
      ok: true,
      state: 'failed',
    });
  });
});
