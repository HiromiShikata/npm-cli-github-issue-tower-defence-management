import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createFileRateLimitWriteQueue,
  resendQueuedRateLimitWrites,
  type RateLimitWriteQueue,
  wrapWithRateLimitWriteQueue,
} from '../../repositories/issue/rateLimitWriteQueue';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import {
  createConsolePressedOperationQueue,
  type ConsoleOperationResponse,
} from './consolePressedOperationQueue';

const resetAt = '2026-12-29T00:01:00.000Z';

describe('consolePressedOperationQueue', () => {
  let directory: string;
  let writeQueue: RateLimitWriteQueue;
  let now: Date;
  let writes: string[];
  let limited: boolean;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'pressed-operation-queue-'));
    writeQueue = createFileRateLimitWriteQueue(join(directory, 'writes.json'));
    now = new Date('2026-12-29T00:00:00.000Z');
    writes = [];
    limited = true;
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('returns promptly and persists several pressed operations while every later write is sent once', async () => {
    const target = {
      postComment: async (body: unknown) => {
        if (typeof body !== 'string') throw new Error('Invalid comment');
        if (limited) throw new GitHubRateLimitError('exhausted', resetAt);
        writes.push(`comment:${body}`);
        return { ok: true, body };
      },
      postStatus: async (status: unknown) => {
        if (typeof status !== 'string') throw new Error('Invalid status');
        if (limited) throw new GitHubRateLimitError('exhausted', resetAt);
        writes.push(`status:${status}`);
        return { ok: true, status };
      },
      readIssue: async () => {
        if (limited) throw new GitHubRateLimitError('exhausted', resetAt);
        return { title: 'read' };
      },
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: ['postComment', 'postStatus'],
      tokenKey: 'https://github.com/example/repository/issues/1',
      queue: writeQueue,
      now: () => now,
      log: () => undefined,
    });
    const dispatch = async (
      requestPath: string,
      body: Record<string, unknown>,
    ): Promise<ConsoleOperationResponse> => {
      if (requestPath === '/api/comment') {
        return {
          statusCode: 200,
          body: await wrapped.postComment(String(body.text)),
        };
      }
      if (requestPath === '/api/status-comment') {
        return {
          statusCode: 200,
          body: await wrapped
            .postStatus(String(body.status))
            .then(() => wrapped.postComment(String(body.text))),
        };
      }
      return { statusCode: 200, body: await target.readIssue() };
    };
    const pressedQueue = createFileRateLimitWriteQueue(
      join(directory, 'pressed.json'),
    );
    const queue = createConsolePressedOperationQueue({
      queue: pressedQueue,
      now: () => now,
      log: () => undefined,
      dispatch,
    });

    const responses = await Promise.all([
      queue.run('/api/comment', { text: 'one' }),
      queue.run('/api/status-comment', { status: 'Done', text: 'two' }),
      queue.run('/api/read', {}),
    ]);

    for (const response of responses) {
      expect(response.statusCode).toBe(200);
      expect(response.body).toMatchObject({ ok: true, queued: true });
    }
    expect(
      JSON.parse(readFileSync(join(directory, 'writes.json'), 'utf8')),
    ).toHaveLength(3);
    expect(
      JSON.parse(readFileSync(join(directory, 'pressed.json'), 'utf8')),
    ).toHaveLength(1);

    const restartedQueue = createConsolePressedOperationQueue({
      queue: pressedQueue,
      now: () => now,
      log: () => undefined,
      dispatch,
    });
    limited = false;
    now = new Date(resetAt);
    await restartedQueue.resend();
    await restartedQueue.resend();
    const resolveTarget = () => target;
    await resendQueuedRateLimitWrites({
      queue: writeQueue,
      resolveTarget,
      now: () => now,
      log: () => undefined,
    });
    await resendQueuedRateLimitWrites({
      queue: writeQueue,
      resolveTarget,
      now: () => now,
      log: () => undefined,
    });

    expect(writes.sort()).toEqual(
      ['comment:two', 'comment:one', 'status:Done'].sort(),
    );
    expect(writes).toHaveLength(3);
    expect(writeQueue.list()).toEqual([]);
    expect(pressedQueue.list()).toEqual([]);
  });

  it('replays a rate-limited read without repeating a completed write, including after restart', async () => {
    let pressed = 0;
    let written = 0;
    let writtenTwice = 0;
    let lost = 0;
    let successfulReads = 0;
    let limitedRead = true;
    const target = {
      write: async (value: string) => {
        written += 1;
        if (written > 1) writtenTwice += 1;
        return value;
      },
      read: async () => {
        if (limitedRead) throw new GitHubRateLimitError('exhausted', resetAt);
        successfulReads += 1;
        return 'read';
      },
    };
    const queuePath = join(directory, 'pressed.json');
    const createQueue = () =>
      createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(queuePath),
        now: () => now,
        log: (line: string) => {
          if (line.includes('lost')) lost += 1;
        },
        dispatch: async (
          _requestPath: string,
          body: Record<string, unknown>,
        ): Promise<ConsoleOperationResponse> => ({
          statusCode: 200,
          body: {
            written: await wrapped.write(String(body.value)),
            read: await target.read(),
          },
        }),
      });
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: ['write'],
      tokenKey: 'https://github.com/example/repository/issues/1',
      queue: writeQueue,
      now: () => now,
      log: () => undefined,
    });

    const queue = createQueue();
    pressed += 1;
    await expect(
      queue.run('/api/read-after-write', { value: 'once' }),
    ).resolves.toEqual({ statusCode: 200, body: { ok: true, queued: true } });
    expect(written).toBe(1);
    expect(successfulReads).toBe(0);
    expect(createFileRateLimitWriteQueue(queuePath).list()).toHaveLength(1);

    await queue.resend();
    expect(createFileRateLimitWriteQueue(queuePath).list()).toHaveLength(1);

    limitedRead = false;
    now = new Date(resetAt);
    const restartedQueue = createQueue();
    await restartedQueue.resend();

    expect(pressed).toBe(1);
    expect(written).toBe(1);
    expect(writtenTwice).toBe(0);
    expect(successfulReads).toBe(1);
    expect(lost).toBe(0);
    expect(createFileRateLimitWriteQueue(queuePath).list()).toEqual([]);
  });
});
