import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFileRateLimitWriteQueue } from '../../repositories/issue/rateLimitWriteQueue';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import { createConsolePressedOperationQueue } from './consolePressedOperationQueue';

const first = { actionId: 'earlier', acceptsInProgress: true };
const later = {
  actionId: 'later',
  acceptsInProgress: true,
  predecessorActionId: 'earlier',
  text: 'later body',
};
const minute = 60_000;

describe('pressed operation predecessor evidence', () => {
  let directory: string;
  let now: Date;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'predecessor-evidence-'));
    now = new Date('2026-01-01T00:00:00Z');
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  const readStoredActionRecord = (actionId: string) => {
    const path = join(directory, '.console-action-results.json');
    if (!existsSync(path)) return null;
    // The fixture is written by this test in the expected record format.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const records: Record<
      string,
      { body: Record<string, unknown>; recordedAtMs: number }
    > = JSON.parse(readFileSync(path, 'utf8'));
    return records[actionId] ?? null;
  };
  const storedRecordReader = { readStoredActionRecord };

  it.each([
    ['without restart', false],
    ['after restart', true],
  ])(
    'uses a successful stored record after outcome eviction %s',
    async (_name, restart) => {
      const dispatch = jest.fn(async (_path: string, _body: unknown) => ({
        statusCode: 200,
        body: { ok: true },
      }));
      const create = () =>
        createConsolePressedOperationQueue({
          queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
          outcomes: createFileRateLimitWriteQueue(
            join(directory, 'outcomes.json'),
          ),
          now: () => now,
          ...storedRecordReader,
          log: () => {},
          dispatch,
        });
      let queue = create();
      await queue.run('/api/comment', first);
      now = new Date(now.getTime() + 24 * 60 * minute + minute);
      writeFileSync(
        join(directory, '.console-action-results.json'),
        JSON.stringify({
          earlier: {
            recordedAtMs: now.getTime(),
            statusCode: 200,
            body: { ok: true, actionId: 'earlier' },
          },
        }),
      );
      if (restart) {
        queue = create();
        await queue.resend();
      }
      dispatch.mockClear();
      const response = await queue.run('/api/triage', later);
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch).toHaveBeenCalledWith('/api/triage', later);
      expect(response).toMatchObject({ statusCode: 200, body: { ok: true } });
    },
  );

  it.each([
    ['failed stored record', true],
    ['missing evidence', false],
  ])('rejects %s', async (_name, stored) => {
    const dispatch = jest.fn(async (_path: string, _body: unknown) => ({
      statusCode: 200,
      body: { ok: true },
    }));
    const queue = createConsolePressedOperationQueue({
      queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
      outcomes: createFileRateLimitWriteQueue(join(directory, 'outcomes.json')),
      now: () => now,
      ...storedRecordReader,
      log: () => {},
      dispatch,
    });
    {
      const failed = createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
        outcomes: createFileRateLimitWriteQueue(
          join(directory, 'outcomes.json'),
        ),
        now: () => now,
        ...storedRecordReader,
        log: () => {},
        dispatch: async () => ({ statusCode: 500, body: { ok: false } }),
      });
      await failed.run('/api/comment', first);
      now = new Date(now.getTime() + 24 * 60 * minute + minute);
      if (stored)
        writeFileSync(
          join(directory, '.console-action-results.json'),
          JSON.stringify({
            earlier: {
              recordedAtMs: now.getTime(),
              statusCode: 500,
              body: { ok: false, actionId: 'earlier' },
            },
          }),
        );
    }
    const response = await queue.run('/api/triage', later);
    expect(dispatch).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      statusCode: 409,
      body: { ok: false, error: 'Predecessor operation failed' },
    });
  });

  it('waits for a stored pending intent until success', async () => {
    writeFileSync(
      join(directory, '.console-action-results.json'),
      JSON.stringify({
        earlier: {
          recordedAtMs: now.getTime(),
          statusCode: 500,
          body: { ok: false, issueCreationPending: true, actionId: 'earlier' },
        },
      }),
    );
    const dispatch = jest.fn(async (_path: string, _body: unknown) => ({
      statusCode: 200,
      body: { ok: true },
    }));
    const create = () =>
      createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
        outcomes: createFileRateLimitWriteQueue(
          join(directory, 'outcomes.json'),
        ),
        now: () => now,
        ...storedRecordReader,
        log: () => {},
        dispatch,
      });
    const queue = create();
    const response = await queue.run('/api/triage', later);
    expect(dispatch).not.toHaveBeenCalled();
    writeFileSync(
      join(directory, '.console-action-results.json'),
      JSON.stringify({
        earlier: {
          recordedAtMs: now.getTime(),
          statusCode: 200,
          body: { ok: true, actionId: 'earlier' },
        },
      }),
    );
    await queue.resend();
    await response.backgroundTask;
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('waits for an in-flight predecessor to complete', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writes: string[] = [];
    const queue = createConsolePressedOperationQueue({
      queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
      now: () => now,
      log: () => {},
      dispatch: async (path) => {
        if (path === '/api/comment')
          return {
            statusCode: 200,
            body: { state: 'in_progress' },
            backgroundTask: gate,
          };
        writes.push(path);
        return { statusCode: 200, body: { ok: true } };
      },
    });
    const accepted = await queue.run('/api/comment', first);
    const response = await queue.run('/api/triage', later);
    expect(writes).toEqual([]);
    release();
    await accepted.backgroundTask;
    await response.backgroundTask;
    await queue.resend();
    expect(writes).toEqual(['/api/triage']);
  });

  it.each([
    ['failed', true, 0],
    ['maximum attempts', false, 5],
  ])(
    'rejects a queued predecessor with %s',
    async (_name, failed, resendAttempts) => {
      const stored = createFileRateLimitWriteQueue(
        join(directory, 'pressed.json'),
      );
      stored.append({
        id: 'earlier',
        method: 'dispatch',
        args: [
          {
            requestPath: '/api/comment',
            body: first,
            acceptedAt: now.toISOString(),
            completedWrites: [],
            attemptedWrites: [],
            failed,
          },
        ],
        tokenKey: '/api/comment',
        enqueuedAt: now.toISOString(),
        rateLimitResetAt: null,
        resendAttempts,
      });
      const dispatch = jest.fn(async (_path: string, _body: unknown) => ({
        statusCode: 200,
        body: { ok: true },
      }));
      const queue = createConsolePressedOperationQueue({
        queue: stored,
        now: () => now,
        log: () => {},
        dispatch,
      });
      const response = await queue.run('/api/triage', later);
      expect(dispatch).not.toHaveBeenCalled();
      expect(response).toMatchObject({
        statusCode: 409,
        body: { error: 'Predecessor operation failed' },
      });
    },
  );

  it('waits for a rate-limited predecessor to succeed', async () => {
    const writes: string[] = [];
    let limited = true;
    const reset = '2026-01-01T00:01:00.000Z';
    const queue = createConsolePressedOperationQueue({
      queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
      now: () => now,
      log: () => {},
      dispatch: async (path) => {
        if (path === '/api/comment' && limited)
          throw new GitHubRateLimitError('limited', reset);
        writes.push(path);
        return { statusCode: 200, body: { ok: true } };
      },
    });
    await queue.run('/api/comment', first);
    await queue.run('/api/triage', later);
    expect(writes).toEqual([]);
    limited = false;
    now = new Date(reset);
    await queue.resend();
    await queue.resend();
    expect(writes).toEqual(['/api/comment', '/api/triage']);
  });

  it.each([
    [23 * 60 + 59, true],
    [24 * 60 + 1, false],
  ])(
    'uses an outcome at %i minutes after completion: %s',
    async (elapsed, expected) => {
      const outcomes = createFileRateLimitWriteQueue(
        join(directory, 'outcomes.json'),
      );
      const dispatch = jest.fn(async (_path: string, _body: unknown) => ({
        statusCode: 200,
        body: { ok: true },
      }));
      const queue = createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
        outcomes,
        now: () => now,
        log: () => {},
        dispatch,
      });
      await queue.run('/api/comment', first);
      dispatch.mockClear();
      now = new Date(now.getTime() + elapsed * minute);
      const response = await queue.run('/api/triage', later);
      expect(dispatch.mock.calls.length).toBe(expected ? 1 : 0);
      expect(response.statusCode).toBe(expected ? 200 : 409);
    },
  );
});
