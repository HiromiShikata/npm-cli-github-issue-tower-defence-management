import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createFileRateLimitWriteQueue,
  isRateLimitWriteError,
  resendQueuedRateLimitWrites,
  type RateLimitQueuedWrite,
  type RateLimitWriteQueue,
  wrapWithRateLimitWriteQueue,
} from './rateLimitWriteQueue';
import { GraphqlRateLimitError } from './throwIfGraphqlRateLimitError';
import { GitHubRateLimitError } from './githubRateLimitRetry';

const NOW = new Date('2026-10-25T00:00:00.000Z');
const RESET_AT = '2026-10-25T00:01:00.000Z';

const queuedWrite = (
  overrides: Partial<RateLimitQueuedWrite> = {},
): RateLimitQueuedWrite => ({
  id: 'write-1',
  tokenKey: 'owner',
  method: 'postComment',
  args: ['issue-1', 'body'],
  enqueuedAt: NOW.toISOString(),
  rateLimitResetAt: null,
  ...overrides,
});

const inMemoryQueue = (
  items: RateLimitQueuedWrite[] = [],
): RateLimitWriteQueue => {
  const stored = [...items];
  return {
    append: (item) => stored.push(item),
    list: () => [...stored],
    remove: (id) => {
      const index = stored.findIndex((item) => item.id === id);
      if (index >= 0) stored.splice(index, 1);
    },
  };
};

describe('wrapWithRateLimitWriteQueue', () => {
  it('queues a rate-limit write once, logs it, and rethrows the same error', async () => {
    const queue = inMemoryQueue();
    const error = new GitHubRateLimitError('exhausted', RESET_AT);
    const log: string[] = [];
    const target = {
      postComment: async (issueId: string, body: string) => {
        void issueId;
        void body;
        throw error;
      },
    };

    await expect(
      wrapWithRateLimitWriteQueue({
        target,
        methodNames: ['postComment'],
        tokenKey: 'owner',
        queue,
        now: () => NOW,
        log: (line) => log.push(line),
      }).postComment('issue-1', 'body'),
    ).rejects.toBe(error);
    expect(queue.list()).toEqual([
      expect.objectContaining({
        tokenKey: 'owner',
        method: 'postComment',
        args: ['issue-1', 'body'],
        enqueuedAt: NOW.toISOString(),
        rateLimitResetAt: RESET_AT,
      }),
    ]);
    expect(log[0]).toEqual(expect.stringContaining('postComment'));
    expect(log[0]).toEqual(expect.stringContaining('owner'));
    expect(log[0]).toEqual(expect.stringContaining(queue.list()[0].id));
  });

  it('does not queue non-rate-limit errors or successful calls', async () => {
    const queue = inMemoryQueue();
    const nonRateLimitError = new Error('validation failed');
    const target = {
      fail: async () => {
        throw nonRateLimitError;
      },
      succeed: async () => 'result',
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: ['fail', 'succeed'],
      tokenKey: 'owner',
      queue,
      now: () => NOW,
      log: () => undefined,
    });

    await expect(wrapped.fail()).rejects.toBe(nonRateLimitError);
    await expect(wrapped.succeed()).resolves.toBe('result');
    expect(queue.list()).toEqual([]);
  });

  it('passes through methods that are not intercepted', async () => {
    const queue = inMemoryQueue();
    const target = {
      read: async (value: string) => `read:${value}`,
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: [],
      tokenKey: 'owner',
      queue,
      now: () => NOW,
      log: () => undefined,
    });

    await expect(wrapped.read('value')).resolves.toBe('read:value');
    expect(queue.list()).toEqual([]);
  });
});

describe('createFileRateLimitWriteQueue', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(tmpdir());
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('persists entries across queue instances as an atomic JSON array', () => {
    const filePath = join(directory, 'queue.json');
    const item = queuedWrite();
    createFileRateLimitWriteQueue(filePath).append(item);

    expect(createFileRateLimitWriteQueue(filePath).list()).toEqual([item]);
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual([item]);
    expect(readFileSync(filePath, 'utf8')).toContain('[');
    expect(readdirSync(directory)).toEqual(['queue.json']);
  });

  it('returns an empty list for a missing file and reports a corrupt file path', () => {
    const filePath = join(directory, 'missing.json');
    expect(createFileRateLimitWriteQueue(filePath).list()).toEqual([]);

    const corruptPath = join(directory, 'corrupt.json');
    writeFileSync(corruptPath, 'not-json');
    expect(() => createFileRateLimitWriteQueue(corruptPath).list()).toThrow(
      corruptPath,
    );
  });
});

describe('resendQueuedRateLimitWrites', () => {
  it('waits at the first future reset and does not send later entries', async () => {
    const queue = inMemoryQueue([
      queuedWrite({ id: 'first', rateLimitResetAt: RESET_AT }),
      queuedWrite({ id: 'second', rateLimitResetAt: null }),
    ]);
    const calls: string[] = [];

    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({
        postComment: async () => {
          calls.push('sent');
        },
      }),
      now: () => NOW,
      log: () => undefined,
    });

    expect(result).toEqual({ sent: 0, failed: 0, waitingUntil: RESET_AT });
    expect(calls).toEqual([]);
    expect(queue.list().map((item) => item.id)).toEqual(['first', 'second']);
  });

  it('resends ready entries in order, removes successes, and logs success', async () => {
    const queue = inMemoryQueue([
      queuedWrite({
        id: 'first',
        method: 'first',
        args: [1],
        rateLimitResetAt: null,
      }),
      queuedWrite({
        id: 'second',
        method: 'second',
        args: [2],
        rateLimitResetAt: NOW.toISOString(),
      }),
    ]);
    const calls: string[] = [];
    const log: string[] = [];
    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({
        first: async (...args) => calls.push(`first:${String(args[0])}`),
        second: async (...args) => calls.push(`second:${String(args[0])}`),
      }),
      now: () => NOW,
      log: (line) => log.push(line),
    });

    expect(result).toEqual({ sent: 2, failed: 0, waitingUntil: null });
    expect(calls).toEqual(['first:1', 'second:2']);
    expect(queue.list()).toEqual([]);
    expect(log).toEqual([
      expect.stringMatching(/first.*success/),
      expect.stringMatching(/second.*success/),
    ]);
  });

  it('keeps a rate-limit failure in place and stops', async () => {
    const queue = inMemoryQueue([
      queuedWrite({ id: 'first', rateLimitResetAt: null }),
      queuedWrite({ id: 'second', rateLimitResetAt: null }),
    ]);
    const log: string[] = [];
    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({
        postComment: async () => {
          throw new GitHubRateLimitError('again', RESET_AT);
        },
      }),
      now: () => NOW,
      log: (line) => log.push(line),
    });

    expect(result).toEqual({ sent: 0, failed: 1, waitingUntil: RESET_AT });
    expect(queue.list().map((item) => item.id)).toEqual(['first', 'second']);
    expect(log[0]).toEqual(
      expect.stringMatching(/first.*postComment.*failure/),
    );
  });

  it('removes non-rate-limit failures, logs their messages, and continues', async () => {
    const queue = inMemoryQueue([
      queuedWrite({ id: 'first', rateLimitResetAt: null }),
      queuedWrite({ id: 'second', rateLimitResetAt: null }),
    ]);
    const calls: string[] = [];
    let attempts = 0;
    const log: string[] = [];
    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({
        postComment: async () => {
          attempts += 1;
          if (attempts === 1) throw new Error('permanent failure');
          calls.push('second');
        },
      }),
      now: () => NOW,
      log: (line) => log.push(line),
    });

    expect(result).toEqual({ sent: 1, failed: 1, waitingUntil: null });
    expect(calls).toEqual(['second']);
    expect(queue.list()).toEqual([]);
    expect(log[0]).toEqual(
      expect.stringMatching(/first.*failure.*permanent failure/),
    );
    expect(log[1]).toEqual(expect.stringMatching(/second.*success/));
  });

  it('removes unresolved targets and logs the token key as a failure', async () => {
    const queue = inMemoryQueue([queuedWrite({ tokenKey: 'missing-token' })]);
    const log: string[] = [];
    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => undefined,
      now: () => NOW,
      log: (line) => log.push(line),
    });

    expect(result).toEqual({ sent: 0, failed: 1, waitingUntil: null });
    expect(queue.list()).toEqual([]);
    expect(log[0]).toEqual(expect.stringMatching(/missing-token.*failure/));
  });
});

describe('isRateLimitWriteError', () => {
  it('classifies supported rate-limit errors and rejects unrelated values', () => {
    const cases: Array<{ error: unknown; expected: boolean }> = [
      { error: new GitHubRateLimitError('rest'), expected: true },
      { error: new GraphqlRateLimitError('graphql'), expected: true },
      { error: { errors: [{ type: 'RATE_LIMITED' }] }, expected: true },
      { error: { errors: [{ type: 'RATE_LIMIT' }] }, expected: true },
      { error: new Error('other'), expected: false },
      { error: 'rate limit', expected: false },
      { error: null, expected: false },
      { error: undefined, expected: false },
    ];

    expect(cases.map(({ error }) => isRateLimitWriteError(error))).toEqual(
      cases.map(({ expected }) => expected),
    );
  });
});
