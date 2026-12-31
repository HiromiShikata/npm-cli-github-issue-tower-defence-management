import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createFileRateLimitWriteQueue } from '../../repositories/issue/rateLimitWriteQueue';
import { readConsoleActionRecords } from './consoleActionResultStore';
import { createConsolePressedOperationQueue } from './consolePressedOperationQueue';
import { createFilePressedOperationOutcomeStore } from './pressedOperationOutcomeStore';

const first = { actionId: 'earlier', acceptsInProgress: true };
const later = {
  actionId: 'later',
  acceptsInProgress: true,
  predecessorActionId: 'earlier',
  text: 'later body',
};
const hour = 60 * 60 * 1000;
const day = 24 * hour;

describe('pressed operation outcome retention', () => {
  let directory: string;
  let now: Date;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'outcome-retention-'));
    now = new Date('2026-02-01T00:00:00Z');
  });
  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });

  it.each([
    ['succeeded at 25 hours without restart', 25 * hour, true, false, true],
    ['succeeded at 25 hours after restart', 25 * hour, true, true, true],
    ['succeeded at 29 days without restart', 29 * day, true, false, true],
    ['succeeded at 29 days after restart', 29 * day, true, true, true],
    ['failed at 25 hours without restart', 25 * hour, false, false, false],
    ['failed at 25 hours after restart', 25 * hour, false, true, false],
    [
      'expired at 30 days and one hour without restart',
      30 * day + hour,
      true,
      false,
      false,
    ],
    [
      'expired at 30 days and one hour after restart',
      30 * day + hour,
      true,
      true,
      false,
    ],
  ])('%s', async (_name, elapsed, succeeds, restart, expected) => {
    const dispatch = jest.fn(async (path: string, _body: unknown) =>
      path === '/api/comment' && !succeeds
        ? { statusCode: 500, body: { ok: false } }
        : { statusCode: 200, body: { ok: true } },
    );
    const create = () =>
      createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
        outcomes: createFileRateLimitWriteQueue(
          join(directory, 'outcomes.json'),
        ),
        now: () => now,
        readStoredActionRecord: (actionId: string) =>
          readConsoleActionRecords(directory, now.getTime())[actionId] ?? null,
        log: () => {},
        dispatch,
      });
    let queue = create();
    await queue.run('/api/comment', first);
    now = new Date(now.getTime() + elapsed);
    if (restart) {
      queue = create();
      await queue.resend();
    }
    dispatch.mockClear();
    const response = await queue.run('/api/triage', later);
    if (expected) {
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch).toHaveBeenCalledWith('/api/triage', later);
      expect(response).toMatchObject({ statusCode: 200, body: { ok: true } });
    } else {
      expect(dispatch).not.toHaveBeenCalled();
      expect(response).toMatchObject({
        statusCode: 409,
        body: { ok: false, error: 'Predecessor operation failed' },
      });
    }
  });

  const seed = (count: number, filePath: string) => {
    const records = Array.from({ length: count }, (_, index) => {
      const completedAt = new Date(
        now.getTime() - Math.floor(index / 300) * day,
      ).toISOString();
      return {
        id: index === 0 ? 'earlier' : `seed-${index}`,
        method: 'outcome',
        tokenKey: '',
        args: ['completed'],
        enqueuedAt: completedAt,
        completedAt,
        rateLimitResetAt: null,
        resendAttempts: 0,
      };
    });
    writeFileSync(
      filePath,
      records.map((record) => JSON.stringify(record)).join('\n') + '\n',
    );
    return createFilePressedOperationOutcomeStore({ filePath, now: () => now });
  };

  it('reads and writes the same number of outcome records per press regardless of retained history', async () => {
    const counts = [];
    for (const count of [1, 9000]) {
      const outcomes = seed(count, join(directory, `outcomes-${count}.jsonl`));
      expect(outcomes.list()).toHaveLength(count);
      const read = jest.spyOn(outcomes, 'list');
      const append = jest.spyOn(outcomes, 'append');
      const dispatch = jest.fn(async () => ({
        statusCode: 200,
        body: { ok: true },
      }));
      const queue = createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(
          join(directory, `pressed-${count}.json`),
        ),
        outcomes,
        now: () => now,
        log: () => {},
        dispatch,
      });
      read.mockClear();
      append.mockClear();
      const response = await queue.run('/api/comment', first);
      expect(response).toMatchObject({ statusCode: 200, body: { ok: true } });
      expect(dispatch).toHaveBeenCalledTimes(1);
      counts.push({
        read: read.mock.results.reduce((sum, result) => {
          const listed: unknown = result.value;
          return sum + (Array.isArray(listed) ? listed.length : 0);
        }, 0),
        written: append.mock.calls.length,
      });
    }
    expect(counts[1]).toEqual(counts[0]);
  });

  it('restarts with 9000 retained outcomes in under one second', async () => {
    const filePath = join(directory, 'outcomes.jsonl');
    seed(9000, filePath);
    const start = performance.now();
    const outcomes = createFilePressedOperationOutcomeStore({
      filePath,
      now: () => now,
    });
    const queue = createConsolePressedOperationQueue({
      queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
      outcomes,
      now: () => now,
      log: () => {},
      dispatch: async () => ({ statusCode: 200, body: { ok: true } }),
    });
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(1000);
    expect(outcomes.list()).toHaveLength(9000);
    const response = await queue.run('/api/triage', later);
    expect(response).toMatchObject({ statusCode: 200, body: { ok: true } });
  });
});
