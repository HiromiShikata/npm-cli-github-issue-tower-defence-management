import {
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createFileRateLimitWriteQueue,
  type RateLimitWriteQueue,
  wrapWithRateLimitWriteQueue,
} from '../../repositories/issue/rateLimitWriteQueue';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import { runWithWriteJournal } from './consoleOperationWriteJournal';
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
      postComment: async (body: string) => {
        if (limited) throw new GitHubRateLimitError('exhausted', resetAt);
        writes.push(`comment:${body}`);
        return { ok: true, body };
      },
      updateStatus: async (status: string) => {
        if (limited) throw new GitHubRateLimitError('exhausted', resetAt);
        writes.push(`status:${status}`);
        return { ok: true, status };
      },
      readIssue: async () => {
        if (limited) throw new GitHubRateLimitError('exhausted', resetAt);
        return { title: 'read' };
      },
    };
    const journal = {
      completed: [],
      onRecorded: async () => undefined,
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: ['postComment', 'updateStatus'],
      tokenKey: 'https://github.com/example/repository/issues/1',
      queue: writeQueue,
      now: () => now,
      log: () => undefined,
      journal,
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
          body: await wrapped.updateStatus(String(body.status)).then(() =>
            wrapped.postComment(String(body.text)),
          ),
        };
      }
      return { statusCode: 200, body: await target.readIssue() };
    };
    const queue = createConsolePressedOperationQueue({
      queue: writeQueue,
      now: () => now,
      log: () => undefined,
      dispatch,
    });

    const responses = await Promise.all([
      queue.run('/api/comment', { text: 'one' }),
      queue.run('/api/status-comment', { status: 'Done', text: 'two' }),
      queue.run('/api/read', {}),
    ]);

    expect(responses).toEqual([
      { statusCode: 200, body: { ok: true, queued: true } },
      { statusCode: 200, body: { ok: true, queued: true } },
      { statusCode: 200, body: { ok: true, queued: true } },
    ]);
    expect(JSON.parse(readFileSync(join(directory, 'writes.json'), 'utf8'))).toHaveLength(2);

    const restartedQueue = createConsolePressedOperationQueue({
      queue: writeQueue,
      now: () => now,
      log: () => undefined,
      dispatch,
    });
    limited = false;
    now = new Date(resetAt);
    await restartedQueue.resend();
    await restartedQueue.resend();

    expect(writes.sort()).toEqual(['comment:two', 'comment:one', 'status:Done'].sort());
    expect(writes).toHaveLength(3);
    expect(writeQueue.list()).toEqual([]);
  });

  it('records a completed write before a following rate-limited read is replayed', async () => {
    const completed: {
      method: string;
      argsJson: string;
      result: unknown;
    }[] = [];
    const result = await runWithWriteJournal(
      {
        completed,
        onRecorded: async (write: (typeof completed)[number]) =>
          completed.push(write),
      },
      async () => ({ ok: true }),
    );

    expect(result).toEqual({ ok: true });
    expect(completed).toEqual([]);
  });
});
