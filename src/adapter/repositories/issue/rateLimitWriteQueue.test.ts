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
  createNonOverlappingRunner,
  isRateLimitWriteError,
  RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS,
  RATE_LIMIT_WRITE_UNKNOWN_RESET_WAIT_MS,
  resendQueuedRateLimitWrites,
  type RateLimitQueuedWrite,
  type RateLimitWriteQueue,
  wrapWithRateLimitWriteQueue,
} from './rateLimitWriteQueue';
import { GraphqlRateLimitError } from './throwIfGraphqlRateLimitError';
import { GitHubRateLimitError } from './githubRateLimitRetry';
import {
  runWithExpectedStatusName,
  runWithOwnerSeen,
} from '../../entry-points/console/consoleRateLimitWriteRouting';

const NOW = new Date('2026-10-25T00:00:00.000Z');
const RESET_AT = '2026-10-25T00:01:00.000Z';
const NEXT_RESET_AT = '2026-10-25T00:02:00.000Z';

const queuedWrite = (
  overrides: Partial<RateLimitQueuedWrite> = {},
): RateLimitQueuedWrite => ({
  id: 'write-1',
  tokenKey: 'https://github.com/acme/portal/issues/1',
  method: 'postComment',
  args: ['issue-1', 'body'],
  enqueuedAt: NOW.toISOString(),
  rateLimitResetAt: null,
  resendAttempts: 0,
  expectedStatusName: null,
  ...overrides,
});

const inMemoryQueue = (
  items: RateLimitQueuedWrite[] = [],
): RateLimitWriteQueue => {
  const stored = [...items];
  return {
    append: (item) => stored.push(item),
    list: () => [...stored],
    update: (item) => {
      const index = stored.findIndex((storedItem) => storedItem.id === item.id);
      if (index >= 0) stored[index] = item;
    },
    remove: (id) => {
      const index = stored.findIndex((item) => item.id === id);
      if (index >= 0) stored.splice(index, 1);
    },
    deadLetter: (id) => {
      const index = stored.findIndex((item) => item.id === id);
      if (index >= 0) stored.splice(index, 1);
    },
  };
};

describe('wrapWithRateLimitWriteQueue', () => {
  it('resolves a queued write with its queue entry id instead of rejecting the rate-limit error', async () => {
    const queue = inMemoryQueue();
    const error = new GitHubRateLimitError('exhausted', RESET_AT);
    const target = {
      postComment: async () => {
        throw error;
      },
    };

    const result = await wrapWithRateLimitWriteQueue({
      target,
      methodNames: ['postComment'],
      tokenKey: 'https://github.com/acme/portal/issues/1',
      queue,
      now: () => NOW,
      log: () => undefined,
    }).postComment();

    const [item] = queue.list();
    expect(result).toEqual({
      ok: true,
      queued: true,
      queueEntryId: item?.id,
    });
  });

  it('queues a rate-limit write with its reset and zero resend attempts', async () => {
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

    const result = await wrapWithRateLimitWriteQueue({
      target,
      methodNames: ['postComment'],
      tokenKey: 'https://github.com/acme/portal/issues/1',
      queue,
      now: () => NOW,
      log: (line) => log.push(line),
    }).postComment('issue-1', 'body');
    expect(result).toEqual({
      ok: true,
      queued: true,
      queueEntryId: queue.list()[0]?.id,
    });
    expect(queue.list()).toEqual([
      expect.objectContaining({
        rateLimitResetAt: RESET_AT,
        resendAttempts: 0,
      }),
    ]);
    const [firstItem] = queue.list();
    expect(log[0]).toEqual(expect.stringContaining(firstItem?.id ?? ''));
  });

  it('uses the unknown-reset fallback and does not queue unrelated errors', async () => {
    const queue = inMemoryQueue();
    const target = {
      postComment: async () => {
        throw new GitHubRateLimitError('exhausted', null);
      },
      fail: async () => {
        throw new Error('validation failed');
      },
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: ['postComment', 'fail'],
      tokenKey: 'owner',
      queue,
      now: () => NOW,
      log: () => undefined,
    });

    const queuedResult = await wrapped.postComment();
    expect(queuedResult).toEqual({
      ok: true,
      queued: true,
      queueEntryId: queue.list()[0]?.id,
    });
    await expect(wrapped.fail()).rejects.toThrow('validation failed');
    expect(queue.list()[0].rateLimitResetAt).toBe(
      new Date(
        NOW.getTime() + RATE_LIMIT_WRITE_UNKNOWN_RESET_WAIT_MS,
      ).toISOString(),
    );
  });

  it('stores the expected status name captured by the execution context', async () => {
    const queue = inMemoryQueue();
    const error = new GitHubRateLimitError('exhausted', RESET_AT);
    const target = {
      updateStatus: async () => {
        throw error;
      },
      createComment: async () => {
        throw error;
      },
    };

    await runWithExpectedStatusName('Awaiting Workspace', async () => {
      const statusResult = await wrapWithRateLimitWriteQueue({
        target,
        methodNames: ['updateStatus'],
        tokenKey: 'status-token',
        queue,
        now: () => NOW,
        log: () => undefined,
      }).updateStatus();
      expect(statusResult).toEqual({
        ok: true,
        queued: true,
        queueEntryId: queue.list()[0]?.id,
      });
    });
    await expect(
      wrapWithRateLimitWriteQueue({
        target,
        methodNames: ['updateStatus'],
        tokenKey: 'outside-token',
        queue,
        now: () => NOW,
        log: () => undefined,
      }).updateStatus(),
    ).rejects.toThrow('exhausted');
    await runWithExpectedStatusName('Preparation', async () => {
      const commentResult = await wrapWithRateLimitWriteQueue({
        target,
        methodNames: ['createComment'],
        tokenKey: 'comment-token',
        queue,
        now: () => NOW,
        log: () => undefined,
      }).createComment();
      expect(commentResult).toEqual({
        ok: true,
        queued: true,
        queueEntryId: queue.list()[1]?.id,
      });
    });

    expect(queue.list().map((item) => item.expectedStatusName)).toEqual([
      'Awaiting Workspace',
      'Preparation',
    ]);
    expect(queue.list().map((item) => item.ownerSeen)).toEqual([
      { status: 'Awaiting Workspace' },
      { status: 'Preparation' },
    ]);
  });

  it('stores owner-seen fields captured by the execution context', async () => {
    const queue = inMemoryQueue();
    const target = {
      updateIssueTitle: async () => {
        throw new GitHubRateLimitError('exhausted', RESET_AT);
      },
    };

    await runWithOwnerSeen({ title: 'T1' }, async () => {
      await wrapWithRateLimitWriteQueue({
        target,
        methodNames: ['updateIssueTitle'],
        tokenKey: 'title-token',
        queue,
        now: () => NOW,
        log: () => undefined,
      }).updateIssueTitle();
    });

    expect(queue.list()[0]?.ownerSeen).toEqual({ title: 'T1' });
  });
});

describe('legacy rate-limit write queue entries', () => {
  it('loads expectedStatusName as ownerSeen.status for legacy entries', () => {
    const directory = mkdtempSync(join(tmpdir(), 'rate-limit-queue-'));
    try {
      const filePath = join(directory, 'queue.json');
      writeFileSync(
        filePath,
        JSON.stringify([queuedWrite({ expectedStatusName: 'Preparation' })]),
      );

      expect(
        createFileRateLimitWriteQueue(filePath).list()[0]?.ownerSeen,
      ).toEqual({
        status: 'Preparation',
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('createFileRateLimitWriteQueue', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'rate-limit-queue-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('persists entries, updates in place, and atomically writes dead letters', () => {
    const filePath = join(directory, 'queue.json');
    const item = queuedWrite();
    const queue = createFileRateLimitWriteQueue(filePath);
    queue.append(item);
    queue.update({ ...item, resendAttempts: 1 });
    queue.deadLetter(item.id);

    expect(queue.list()).toEqual([]);
    expect(
      JSON.parse(readFileSync(`${filePath}.dead-letter.json`, 'utf8')),
    ).toEqual([{ ...item, resendAttempts: 1 }]);
    expect(readdirSync(directory).sort()).toEqual([
      'queue.json',
      'queue.json.dead-letter.json',
    ]);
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

  it('loads a legacy entry without expectedStatusName as unrecorded', () => {
    const filePath = join(directory, 'legacy.json');
    const legacyEntry = { ...queuedWrite() };
    delete legacyEntry.expectedStatusName;
    writeFileSync(filePath, JSON.stringify([legacyEntry]));

    expect(createFileRateLimitWriteQueue(filePath).list()).toEqual([
      queuedWrite({ expectedStatusName: undefined }),
    ]);
  });

  it('keeps the queue unchanged when the dead-letter file is corrupt', () => {
    const filePath = join(directory, 'queue.json');
    const item = queuedWrite();
    const queue = createFileRateLimitWriteQueue(filePath);
    queue.append(item);
    const deadLetterFilePath = `${filePath}.dead-letter.json`;
    writeFileSync(deadLetterFilePath, 'not-json');
    const queueFileBeforeDeadLetter = readFileSync(filePath, 'utf8');

    expect(() => queue.deadLetter(item.id)).toThrow(deadLetterFilePath);
    expect(queue.list()).toEqual([item]);
    expect(readFileSync(filePath, 'utf8')).toBe(queueFileBeforeDeadLetter);
  });

  it('appends to existing dead-letter entries without changing their order', () => {
    const filePath = join(directory, 'queue.json');
    const firstDeadLetter = queuedWrite({ id: 'dead-letter-1' });
    const item = queuedWrite({ id: 'write-2' });
    writeFileSync(
      `${filePath}.dead-letter.json`,
      JSON.stringify([firstDeadLetter]),
    );
    const queue = createFileRateLimitWriteQueue(filePath);
    queue.append(item);

    queue.deadLetter(item.id);

    expect(queue.list()).toEqual([]);
    expect(
      JSON.parse(readFileSync(`${filePath}.dead-letter.json`, 'utf8')),
    ).toEqual([firstDeadLetter, item]);
  });
});

describe('resendQueuedRateLimitWrites', () => {
  it.each([
    {
      method: 'createNewIssue' as const,
      args: ['acme', 'portal', 'Task', 'Body'],
    },
    {
      method: 'createComment' as const,
      args: ['issue-1', 'Body'],
    },
  ])(
    'does not create the same $method twice when removal fails after acceptance',
    async ({ method, args }) => {
      const item = queuedWrite({ id: 'create-once', method, args });
      const stored = [item];
      const create = jest.fn<Promise<void>, unknown[]>().mockResolvedValue();
      let removeAttempts = 0;
      const queue: RateLimitWriteQueue = {
        append: (queuedItem) => stored.push(queuedItem),
        list: () => [...stored],
        update: (updatedItem) => {
          const index = stored.findIndex(({ id }) => id === updatedItem.id);
          if (index >= 0) stored[index] = updatedItem;
        },
        remove: (id) => {
          removeAttempts += 1;
          if (removeAttempts === 1) throw new Error('simulated process stop');
          const index = stored.findIndex((queuedItem) => queuedItem.id === id);
          if (index >= 0) stored.splice(index, 1);
        },
        deadLetter: (id) => {
          const index = stored.findIndex((queuedItem) => queuedItem.id === id);
          if (index >= 0) stored.splice(index, 1);
        },
      };
      const params = {
        queue,
        resolveTarget: () => ({ [method]: create }),
        now: () => NOW,
        log: () => undefined,
      };

      await resendQueuedRateLimitWrites(params);
      await resendQueuedRateLimitWrites(params);

      expect(create).toHaveBeenCalledTimes(1);
    },
  );

  it('waits at the first future reset and does not send later entries', async () => {
    const queue = inMemoryQueue([
      queuedWrite({ id: 'first', rateLimitResetAt: RESET_AT }),
      queuedWrite({ id: 'second', rateLimitResetAt: null }),
    ]);
    const calls: string[] = [];
    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ postComment: async () => calls.push('sent') }),
      now: () => NOW,
      log: () => undefined,
    });

    expect(result).toEqual({ sent: 0, failed: 0, waitingUntil: RESET_AT });
    expect(calls).toEqual([]);
  });

  it('resends ready entries in order, removes successes, and logs success', async () => {
    const queue = inMemoryQueue([
      queuedWrite({ id: 'first', method: 'first', args: [1] }),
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

  it('skips entries rejected by shouldSend and continues with the next entry', async () => {
    const first = queuedWrite({ id: 'first', method: 'updateStatus' });
    const second = queuedWrite({ id: 'second', method: 'createComment' });
    const queue = inMemoryQueue([first, second]);
    const updateStatus = jest.fn<Promise<void>, unknown[]>();
    const createComment = jest.fn<Promise<void>, unknown[]>();
    const log: string[] = [];

    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateStatus, createComment }),
      now: () => NOW,
      log: (line) => log.push(line),
      shouldSend: jest
        .fn<Promise<boolean>, [RateLimitQueuedWrite]>()
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true),
    });

    expect(queue.list()).toEqual([]);
    expect(createComment).toHaveBeenCalledTimes(1);
    expect(updateStatus).not.toHaveBeenCalled();
    expect(result).toEqual({ sent: 1, failed: 0, waitingUntil: null });
    expect(log).toEqual([
      expect.stringMatching(new RegExp(`${first.id}.*skipped`)),
      expect.stringMatching(new RegExp(`${second.id}.*success`)),
    ]);
  });

  it('updates a rate-limit reset in place and stops without incrementing attempts', async () => {
    const queue = inMemoryQueue([
      queuedWrite({ id: 'first', rateLimitResetAt: null }),
      queuedWrite({ id: 'second', rateLimitResetAt: null }),
    ]);
    const log: string[] = [];
    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({
        postComment: async () => {
          throw new GitHubRateLimitError('again', NEXT_RESET_AT);
        },
      }),
      now: () => NOW,
      log: (line) => log.push(line),
    });

    expect(result).toEqual({ sent: 0, failed: 1, waitingUntil: NEXT_RESET_AT });
    expect(queue.list()).toEqual([
      queuedWrite({ id: 'first', rateLimitResetAt: NEXT_RESET_AT }),
      queuedWrite({ id: 'second', rateLimitResetAt: null }),
    ]);
    expect(log[0]).toEqual(expect.stringMatching(/first.*failure/));
  });

  it('uses the unknown-reset fallback when a resend is GraphQL rate limited', async () => {
    const queue = inMemoryQueue([queuedWrite()]);
    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({
        postComment: async () => {
          const error = Object.assign(new Error('rate limited'), {
            errors: [{ type: 'RATE_LIMITED' }],
          });
          throw error;
        },
      }),
      now: () => NOW,
      log: () => undefined,
    });

    expect(queue.list()[0].rateLimitResetAt).toBe(
      new Date(
        NOW.getTime() + RATE_LIMIT_WRITE_UNKNOWN_RESET_WAIT_MS,
      ).toISOString(),
    );
  });

  it('keeps non-rate-limit failures, increments attempts, and stops the pass', async () => {
    const queue = inMemoryQueue([
      queuedWrite({ id: 'first' }),
      queuedWrite({ id: 'second' }),
    ]);
    const calls: string[] = [];
    const log: string[] = [];
    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({
        postComment: async () => {
          calls.push('first');
          throw new Error('temporary failure');
        },
      }),
      now: () => NOW,
      log: (line) => log.push(line),
    });

    expect(result).toEqual({ sent: 0, failed: 1, waitingUntil: null });
    expect(calls).toEqual(['first']);
    expect(queue.list()).toEqual([
      queuedWrite({ id: 'first', resendAttempts: 1 }),
      queuedWrite({ id: 'second' }),
    ]);
    expect(log[0]).toEqual(
      expect.stringMatching(/first.*failure.*temporary failure/),
    );
  });

  it('counts shouldSend failures, preserves order, and dead-letters after the maximum', async () => {
    const queue = inMemoryQueue([
      queuedWrite({ id: 'first' }),
      queuedWrite({ id: 'second' }),
    ]);
    const createComment = jest.fn<Promise<void>, unknown[]>();
    const shouldSend = jest
      .fn<Promise<boolean>, [RateLimitQueuedWrite]>()
      .mockRejectedValue(new Error('guard read failed'));
    const params = {
      queue,
      resolveTarget: () => ({ postComment: createComment }),
      shouldSend,
      now: () => NOW,
      log: () => undefined,
    };

    await resendQueuedRateLimitWrites(params);
    expect(queue.list()).toEqual([
      queuedWrite({ id: 'first', resendAttempts: 1 }),
      queuedWrite({ id: 'second' }),
    ]);
    expect(createComment).not.toHaveBeenCalled();

    for (let pass = 1; pass < RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS; pass += 1) {
      await resendQueuedRateLimitWrites(params);
    }

    expect(queue.list()).toEqual([queuedWrite({ id: 'second' })]);
    await resendQueuedRateLimitWrites({
      ...params,
      shouldSend: jest.fn<Promise<boolean>, [RateLimitQueuedWrite]>(() =>
        Promise.resolve(true),
      ),
    });
    expect(createComment).toHaveBeenCalledTimes(1);
    expect(queue.list()).toEqual([]);
  });

  it('retains shouldSend failures after five attempts and retries until written', async () => {
    const queue = inMemoryQueue([
      queuedWrite({ id: 'retained-guard-failure' }),
    ]);
    const createComment = jest.fn<Promise<void>, unknown[]>();
    const shouldSend = jest
      .fn<Promise<boolean>, [RateLimitQueuedWrite]>()
      .mockRejectedValue(new Error('guard read failed'));
    const params = {
      queue,
      resolveTarget: () => ({ postComment: createComment }),
      shouldSend,
      retainFailed: true,
      now: () => NOW,
      log: () => undefined,
    };

    for (
      let attempt = 0;
      attempt < RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS;
      attempt += 1
    ) {
      await resendQueuedRateLimitWrites(params);
    }

    expect(queue.list()).toEqual([
      queuedWrite({
        id: 'retained-guard-failure',
        resendAttempts: RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS,
      }),
    ]);
    expect(createComment).not.toHaveBeenCalled();

    await resendQueuedRateLimitWrites({
      ...params,
      shouldSend: jest.fn<Promise<boolean>, [RateLimitQueuedWrite]>(() =>
        Promise.resolve(true),
      ),
    });

    expect(createComment).toHaveBeenCalledTimes(1);
    expect(queue.list()).toEqual([]);
  });

  it('retains unavailable targets when retainFailed is enabled', async () => {
    const item = queuedWrite({ id: 'retained-unavailable-target' });
    const queue = inMemoryQueue([item]);

    for (
      let attempt = 0;
      attempt < RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS;
      attempt += 1
    ) {
      await resendQueuedRateLimitWrites({
        queue,
        resolveTarget: () => undefined,
        retainFailed: true,
        now: () => NOW,
        log: () => undefined,
      });
    }

    expect(queue.list()).toEqual([item]);
  });

  it('waits when shouldSend is rate limited without incrementing attempts', async () => {
    const queue = inMemoryQueue([
      queuedWrite({ id: 'first' }),
      queuedWrite({ id: 'second' }),
    ]);
    const createComment = jest.fn<Promise<void>, unknown[]>();
    const log: string[] = [];
    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ postComment: createComment }),
      shouldSend: jest.fn<Promise<boolean>, [RateLimitQueuedWrite]>(() =>
        Promise.reject(
          new GitHubRateLimitError('guard rate limited', RESET_AT),
        ),
      ),
      now: () => NOW,
      log: (line) => log.push(line),
    });

    expect(result).toEqual({ sent: 0, failed: 1, waitingUntil: RESET_AT });
    expect(queue.list()).toEqual([
      queuedWrite({ id: 'first', rateLimitResetAt: RESET_AT }),
      queuedWrite({ id: 'second' }),
    ]);
    expect(createComment).not.toHaveBeenCalled();
    expect(log[0]).toEqual(
      expect.stringMatching(/first.*failure.*guard rate limited/),
    );
  });

  it('dead-letters an entry after the maximum consecutive transient failures', async () => {
    const queue = inMemoryQueue([
      queuedWrite({ id: 'first' }),
      queuedWrite({ id: 'second' }),
    ]);
    const log: string[] = [];
    const params = {
      queue,
      resolveTarget: () => ({
        postComment: async () => {
          throw new Error('permanent failure');
        },
      }),
      now: () => NOW,
      log: (line: string) => log.push(line),
    };

    for (
      let attempt = 0;
      attempt < RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS;
      attempt += 1
    ) {
      await resendQueuedRateLimitWrites(params);
    }

    expect(queue.list()).toEqual([queuedWrite({ id: 'second' })]);
    expect(log.at(-1)).toEqual(
      expect.stringMatching(
        new RegExp(
          `first.*dead letter.*${RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS}`,
        ),
      ),
    );
    const nextPassCalls: string[] = [];
    await resendQueuedRateLimitWrites({
      ...params,
      resolveTarget: () => ({
        postComment: async () => nextPassCalls.push('second'),
      }),
    });
    expect(nextPassCalls).toEqual(['second']);
  });

  it('dead-letters unresolved targets and logs the token key as a failure', async () => {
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

  it('does not send when persisting attemptedAt fails with a stack overflow', async () => {
    const item = queuedWrite({
      id: 'create-comment-attempted-at-failure',
      method: 'createComment',
      args: ['issue-1', 'Body'],
    });
    const queue = inMemoryQueue([item]);
    queue.update = jest.fn(() => {
      throw new RangeError('Maximum call stack size exceeded');
    });
    const createComment = jest
      .fn<Promise<void>, unknown[]>()
      .mockResolvedValue();
    const log: string[] = [];

    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ createComment }),
      now: () => NOW,
      log: (line) => log.push(line),
    });

    expect(createComment).not.toHaveBeenCalled();
    expect(queue.list()).toEqual([item]);
    expect(log).toContainEqual(
      expect.stringMatching(
        /\[console-write-queue\].*create-comment-attempted-at-failure.*failure.*Maximum call stack size exceeded/,
      ),
    );
  });

  it('does not replace the queue list method while resending', async () => {
    const item = queuedWrite({
      id: 'update-status-list-method',
      method: 'updateStatus',
    });
    const stored = [item];
    const list = () =>
      stored.filter((queuedItem) => queuedItem.id !== 'removed');
    const queue: RateLimitWriteQueue = {
      append: (queuedItem) => stored.push(queuedItem),
      list,
      update(updatedItem) {
        this.list();
        const index = stored.findIndex(({ id }) => id === updatedItem.id);
        if (index >= 0) stored[index] = updatedItem;
      },
      remove(id) {
        const index = stored.findIndex((queuedItem) => queuedItem.id === id);
        if (index >= 0) stored.splice(index, 1);
      },
      deadLetter(id) {
        const index = stored.findIndex((queuedItem) => queuedItem.id === id);
        if (index >= 0) stored.splice(index, 1);
      },
    };
    const originalList = list;
    const updateStatus = jest
      .fn<Promise<void>, unknown[]>()
      .mockResolvedValue();

    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateStatus }),
      now: () => NOW,
      log: () => undefined,
    });

    expect(result.sent).toBe(1);
    expect(updateStatus).toHaveBeenCalledTimes(1);
    expect(Object.getOwnPropertyDescriptor(queue, 'list')?.value).toBe(
      originalList,
    );
  });
});

describe('resendQueuedRateLimitWrites restart confirmation', () => {
  const queueThatFailsCompletedUpdate = (item: RateLimitQueuedWrite) => {
    const queue = inMemoryQueue([item]);
    const originalUpdate = queue.update.bind(queue);
    let completedUpdateFailures = 0;
    queue.update = (updatedItem) => {
      if (
        updatedItem.completedAt !== undefined &&
        completedUpdateFailures === 0
      ) {
        completedUpdateFailures += 1;
        throw new Error('simulated process stop');
      }
      originalUpdate(updatedItem);
    };
    return queue;
  };

  it('does not resend a createComment accepted before a restart when confirmed', async () => {
    const item = queuedWrite({
      id: 'create-comment-restart',
      method: 'createComment',
      args: ['issue-1', 'Body'],
    });
    const queue = queueThatFailsCompletedUpdate(item);
    const createComment = jest
      .fn<Promise<void>, unknown[]>()
      .mockResolvedValue();
    const params = {
      queue,
      resolveTarget: () => ({ createComment }),
      now: () => NOW,
      log: () => undefined,
    };

    await resendQueuedRateLimitWrites(params);

    expect(queue.list()[0]).toEqual(
      expect.objectContaining({ attemptedAt: NOW.toISOString() }),
    );
    expect(createComment).toHaveBeenCalledTimes(1);

    await resendQueuedRateLimitWrites({
      ...params,
      confirmAcceptedBeforeRestart: jest
        .fn<Promise<boolean>, [RateLimitQueuedWrite]>()
        .mockResolvedValue(true),
    });

    expect(createComment).toHaveBeenCalledTimes(1);
    expect(queue.list()).toEqual([]);
  });

  it('resends a createComment when restart confirmation is false', async () => {
    const item = queuedWrite({
      id: 'create-comment-retry',
      method: 'createComment',
      args: ['issue-1', 'Body'],
    });
    const queue = queueThatFailsCompletedUpdate(item);
    const createComment = jest
      .fn<Promise<void>, unknown[]>()
      .mockResolvedValue();
    const params = {
      queue,
      resolveTarget: () => ({ createComment }),
      now: () => NOW,
      log: () => undefined,
    };

    await resendQueuedRateLimitWrites(params);
    await resendQueuedRateLimitWrites({
      ...params,
      confirmAcceptedBeforeRestart: jest
        .fn<Promise<boolean>, [RateLimitQueuedWrite]>()
        .mockResolvedValue(false),
    });

    expect(createComment).toHaveBeenCalledTimes(2);
    expect(queue.list()).toEqual([]);
  });

  it('keeps a createComment queued when restart confirmation fails', async () => {
    const item = queuedWrite({
      id: 'create-comment-confirmation-failure',
      method: 'createComment',
      args: ['issue-1', 'Body'],
    });
    const queue = queueThatFailsCompletedUpdate(item);
    const createComment = jest
      .fn<Promise<void>, unknown[]>()
      .mockResolvedValue();
    const log: string[] = [];
    const params = {
      queue,
      resolveTarget: () => ({ createComment }),
      now: () => NOW,
      log: (line: string) => log.push(line),
    };

    await resendQueuedRateLimitWrites(params);
    await resendQueuedRateLimitWrites({
      ...params,
      confirmAcceptedBeforeRestart: jest
        .fn<Promise<boolean>, [RateLimitQueuedWrite]>()
        .mockRejectedValue(new Error('confirmation unavailable')),
    });

    expect(createComment).toHaveBeenCalledTimes(1);
    expect(queue.list()).toEqual([
      expect.objectContaining({ attemptedAt: NOW.toISOString() }),
    ]);
    expect(log).toContainEqual(
      expect.stringMatching(
        /\[console-write-queue\].*failure.*confirmation unavailable/,
      ),
    );
  });

  it('does not post a comment twice when the first create stores it before throwing', async () => {
    const item = queuedWrite({
      id: 'create-comment-ambiguous-timeout',
      method: 'createComment',
      args: ['issue-1', 'Body'],
    });
    const queue = inMemoryQueue([item]);
    const storedBodies: string[] = [];
    const createComment = jest
      .fn<Promise<void>, unknown[]>()
      .mockImplementation(async (...args) => {
        const body = args[1];
        if (typeof body !== 'string') throw new Error('invalid body');
        storedBodies.push(body);
        throw new Error('request timed out after acceptance');
      });
    const confirmAcceptedBeforeRestart = jest
      .fn<Promise<boolean>, [RateLimitQueuedWrite]>()
      .mockImplementation(async (queuedItem) => {
        const body = queuedItem.args[1];
        return typeof body === 'string' && storedBodies.includes(body);
      });
    const params = {
      queue,
      resolveTarget: () => ({ createComment }),
      now: () => NOW,
      log: () => undefined,
    };

    await resendQueuedRateLimitWrites(params);
    await resendQueuedRateLimitWrites({
      ...params,
      confirmAcceptedBeforeRestart,
    });
    await resendQueuedRateLimitWrites({
      ...params,
      confirmAcceptedBeforeRestart,
    });

    expect(createComment).toHaveBeenCalledTimes(1);
    expect(confirmAcceptedBeforeRestart).toHaveBeenCalledTimes(1);
    expect(queue.list()).toEqual([]);
  });

  it('does not confirm an updateStatus entry with attemptedAt', async () => {
    const item = queuedWrite({
      id: 'update-status-restart',
      method: 'updateStatus',
      args: ['issue-1', 'Done'],
      attemptedAt: NOW.toISOString(),
    });
    const queue = inMemoryQueue([item]);
    const updateStatus = jest
      .fn<Promise<void>, unknown[]>()
      .mockResolvedValue();
    const confirmAcceptedBeforeRestart = jest
      .fn<Promise<boolean>, [RateLimitQueuedWrite]>()
      .mockResolvedValue(true);

    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ updateStatus }),
      now: () => NOW,
      log: () => undefined,
      confirmAcceptedBeforeRestart,
    });

    expect(confirmAcceptedBeforeRestart).not.toHaveBeenCalled();
    expect(updateStatus).toHaveBeenCalledTimes(1);
    expect(queue.list()).toEqual([]);
  });

  it('does not resend a createNewIssue accepted before a restart when confirmed', async () => {
    const item = queuedWrite({
      id: 'create-issue-restart',
      method: 'createNewIssue',
      args: ['acme', 'portal', 'Task', 'Body'],
    });
    const queue = queueThatFailsCompletedUpdate(item);
    const createNewIssue = jest
      .fn<Promise<void>, unknown[]>()
      .mockResolvedValue();
    const params = {
      queue,
      resolveTarget: () => ({ createNewIssue }),
      now: () => NOW,
      log: () => undefined,
    };

    await resendQueuedRateLimitWrites(params);
    await resendQueuedRateLimitWrites({
      ...params,
      confirmAcceptedBeforeRestart: jest
        .fn<Promise<boolean>, [RateLimitQueuedWrite]>()
        .mockResolvedValue(true),
    });

    expect(createNewIssue).toHaveBeenCalledTimes(1);
    expect(queue.list()).toEqual([]);
  });

  it('reports a completion-mark failure and confirms the POST on the next pass', async () => {
    const item = queuedWrite({
      id: 'create-comment-completion-mark-failure',
      method: 'createComment',
      args: ['issue-1', 'Body'],
    });
    const queue = queueThatFailsCompletedUpdate(item);
    const createComment = jest
      .fn<Promise<void>, unknown[]>()
      .mockResolvedValue();
    const log: string[] = [];
    const params = {
      queue,
      resolveTarget: () => ({ createComment }),
      now: () => NOW,
      log: (line: string) => log.push(line),
    };

    const firstPass = await resendQueuedRateLimitWrites(params);

    expect(firstPass).toEqual({ sent: 0, failed: 1, waitingUntil: null });
    expect(createComment).toHaveBeenCalledTimes(1);
    expect(queue.list()).toEqual([
      expect.objectContaining({ attemptedAt: NOW.toISOString() }),
    ]);
    expect(log).toContainEqual(
      expect.stringMatching(
        /\[console-write-queue\].*create-comment-completion-mark-failure.*failure.*simulated process stop/,
      ),
    );

    const secondPass = await resendQueuedRateLimitWrites({
      ...params,
      confirmAcceptedBeforeRestart: jest
        .fn<Promise<boolean>, [RateLimitQueuedWrite]>()
        .mockResolvedValue(true),
    });

    expect(secondPass.sent).toBe(1);
    expect(createComment).toHaveBeenCalledTimes(1);
    expect(queue.list()).toEqual([]);
  });
});

describe('createNonOverlappingRunner', () => {
  it('skips overlapping calls and runs again after the first settles', async () => {
    let resolveFirst: (() => void) | undefined;
    let resolveSecond: (() => void) | undefined;
    const task = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          if (resolveFirst === undefined) {
            resolveFirst = resolve;
          } else {
            resolveSecond = resolve;
          }
        }),
    );
    const run = createNonOverlappingRunner(task);
    const first = run();
    await run();
    expect(task).toHaveBeenCalledTimes(1);
    resolveFirst?.();
    await first;
    const second = run();
    expect(task).toHaveBeenCalledTimes(2);
    resolveSecond?.();
    await second;
  });

  it('propagates rejection and clears the running flag', async () => {
    const error = new Error('resend failed');
    const task = jest
      .fn<Promise<void>, []>()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(undefined);
    const run = createNonOverlappingRunner(task);

    await expect(run()).rejects.toBe(error);
    await expect(run()).resolves.toBeUndefined();
    expect(task).toHaveBeenCalledTimes(2);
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

describe('guarded writes without an owner-seen value', () => {
  it('rethrows a title write with no owner-seen title instead of queueing it', async () => {
    const queue = inMemoryQueue();
    const error = new GitHubRateLimitError('exhausted', RESET_AT);
    const target = {
      updateIssueTitle: async () => {
        throw error;
      },
    };

    await expect(
      wrapWithRateLimitWriteQueue({
        target,
        methodNames: ['updateIssueTitle'],
        tokenKey: 'title-token',
        queue,
        now: () => NOW,
        log: () => undefined,
      }).updateIssueTitle(),
    ).rejects.toBe(error);
    expect(queue.list()).toEqual([]);
  });

  it('queues a comment write without any owner-seen value', async () => {
    const queue = inMemoryQueue();
    const target = {
      createCommentByUrl: async () => {
        throw new GitHubRateLimitError('exhausted', RESET_AT);
      },
    };

    await expect(
      wrapWithRateLimitWriteQueue({
        target,
        methodNames: ['createCommentByUrl'],
        tokenKey: 'comment-token',
        queue,
        now: () => NOW,
        log: () => undefined,
      }).createCommentByUrl(),
    ).resolves.toEqual(expect.objectContaining({ queued: true }));
    expect(queue.list()).toHaveLength(1);
  });
});

describe('resendQueuedRateLimitWrites after a failed check', () => {
  const failingCheck = new Error('console check failed');
  const noSends: string[] = [];

  it.each([
    {
      name: 'stops at the failed entry when continueAfterFailedCheck is not set',
      continueAfterFailedCheck: undefined,
      expectedSent: noSends,
      expectedFailed: 1,
    },
    {
      name: 'continues to the next entry when continueAfterFailedCheck is true',
      continueAfterFailedCheck: true,
      expectedSent: ['b'],
      expectedFailed: 1,
    },
    {
      name: 'passes the error and attempt count to continueAfterFailedCheck and continues when it returns true',
      continueAfterFailedCheck: (error: unknown, resendAttempts: number) =>
        error === failingCheck && resendAttempts === 1,
      expectedSent: ['b'],
      expectedFailed: 1,
    },
    {
      name: 'stops at the failed entry when continueAfterFailedCheck returns false',
      continueAfterFailedCheck: () => false,
      expectedSent: noSends,
      expectedFailed: 1,
    },
  ])(
    '$name',
    async ({ continueAfterFailedCheck, expectedSent, expectedFailed }) => {
      const queue = inMemoryQueue([
        queuedWrite({ id: 'a', args: ['issue-1', 'a'] }),
        queuedWrite({ id: 'b', args: ['issue-1', 'b'] }),
      ]);
      const calls: string[] = [];
      const result = await resendQueuedRateLimitWrites({
        queue,
        resolveTarget: () => ({
          postComment: async (...args: unknown[]) => {
            calls.push(String(args[1]));
          },
        }),
        shouldSend: async (item) => {
          if (item.id === 'a') throw failingCheck;
          return true;
        },
        continueAfterFailedCheck,
        now: () => NOW,
        log: () => undefined,
      });

      expect(result.sent).toBe(expectedSent.length);
      expect(result.failed).toBe(expectedFailed);
      expect(calls).toEqual(expectedSent);
    },
  );

  it('calls onFailedCheckAtAttemptCap with the entry and error at the last resend attempt and removes the entry when it returns true', async () => {
    const atCap = queuedWrite({
      id: 'a',
      resendAttempts: RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS - 1,
    });
    const queue = inMemoryQueue([atCap]);
    const seen: Array<{ id: string; error: unknown }> = [];
    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ postComment: async () => undefined }),
      shouldSend: async () => {
        throw failingCheck;
      },
      retainFailed: true,
      onFailedCheckAtAttemptCap: (item, error) => {
        seen.push({ id: item.id, error });
        return true;
      },
      now: () => NOW,
      log: () => undefined,
    });

    expect(seen).toEqual([{ id: 'a', error: failingCheck }]);
    expect(queue.list()).toEqual([]);
  });

  it('keeps the entry with its final attempt count when onFailedCheckAtAttemptCap returns false', async () => {
    const atCap = queuedWrite({
      id: 'a',
      resendAttempts: RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS - 1,
    });
    const queue = inMemoryQueue([atCap]);
    await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({ postComment: async () => undefined }),
      shouldSend: async () => {
        throw failingCheck;
      },
      retainFailed: true,
      onFailedCheckAtAttemptCap: () => false,
      now: () => NOW,
      log: () => undefined,
    });

    expect(queue.list()).toEqual([
      expect.objectContaining({
        id: 'a',
        resendAttempts: RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS,
      }),
    ]);
  });

  it('reads each entry again from the queue before sending it, so a change made while an earlier entry was being sent is seen', async () => {
    const queue = inMemoryQueue([
      queuedWrite({ id: 'a', args: ['issue-1', 'send-a'] }),
      queuedWrite({ id: 'b', args: ['issue-1', 'send-b'] }),
    ]);
    const calls: string[] = [];
    const result = await resendQueuedRateLimitWrites({
      queue,
      resolveTarget: () => ({
        postComment: async (...args: unknown[]) => {
          calls.push(String(args[1]));
          if (args[1] === 'send-a') {
            const b = queue.list().find((item) => item.id === 'b');
            if (b !== undefined)
              queue.update({ ...b, rateLimitResetAt: RESET_AT });
          }
        },
      }),
      now: () => NOW,
      log: () => undefined,
    });

    expect(calls).toEqual(['send-a']);
    expect(result).toEqual({ sent: 1, failed: 0, waitingUntil: RESET_AT });
  });
});
