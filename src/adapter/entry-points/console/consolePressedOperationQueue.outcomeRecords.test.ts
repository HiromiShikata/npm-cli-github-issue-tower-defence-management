import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createFileRateLimitWriteQueue,
  type RateLimitWriteQueue,
} from '../../repositories/issue/rateLimitWriteQueue';
import { createConsolePressedOperationQueue } from './consolePressedOperationQueue';
import { createFilePressedOperationOutcomeStore } from './pressedOperationOutcomeStore';

describe('pressed operation outcome records', () => {
  let directory: string;
  let now: Date;
  let outcomes: RateLimitWriteQueue;
  let dispatch: jest.Mock<
    Promise<{ statusCode: number; body: { ok: boolean } }>,
    [string, Record<string, unknown>]
  >;

  const createQueue = (store = outcomes) =>
    createConsolePressedOperationQueue({
      queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
      outcomes: store,
      now: () => now,
      log: () => undefined,
      dispatch,
    });

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'pressed-outcomes-'));
    now = new Date('2026-12-29T00:00:00.000Z');
    outcomes = createFilePressedOperationOutcomeStore({
      filePath: join(directory, 'outcomes.jsonl'),
      now: () => now,
    });
    dispatch = jest.fn(
      async (path: string, _body: Record<string, unknown>) => ({
        statusCode: path === '/api/fail' ? 500 : 200,
        body: { ok: path !== '/api/fail' },
      }),
    );
  });

  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('expires outcomes after 30 days while retaining younger outcomes', async () => {
    const cases = [
      {
        elapsed:
          29 * 24 * 60 * 60 * 1000 + 23 * 60 * 60 * 1000 + 59 * 60 * 1000,
        present: true,
      },
      { elapsed: 30 * 24 * 60 * 60 * 1000 + 1, present: false },
    ];
    const start = now.getTime();
    const queue = createQueue();
    await queue.run('/api/write', { actionId: 'press-a' });
    const results = [];
    for (const scenario of cases) {
      now = new Date(start + scenario.elapsed);
      await queue.run('/api/write', {
        actionId: `trigger-${scenario.elapsed}`,
      });
      results.push(
        outcomes
          .list()
          .some((item) => JSON.stringify(item).includes('press-a')),
      );
    }
    expect(results).toEqual(cases.map((scenario) => scenario.present));
  });

  it('fails a dependent with a missing predecessor without dispatching it', async () => {
    const queue = createQueue();
    const result = await queue.run('/api/dependent', {
      actionId: 'dependent',
      predecessorActionId: 'never-recorded',
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      statusCode: 409,
      body: { error: 'Predecessor operation failed' },
    });
  });

  it('reads and writes a constant number of outcome items per press', async () => {
    let count = 0;
    const instrumented: RateLimitWriteQueue = {
      list: () => {
        const items = outcomes.list();
        count += items.length;
        return items;
      },
      append: (item) => {
        count += 1;
        outcomes.append(item);
      },
      update: (item) => {
        count += 1;
        outcomes.update(item);
      },
      remove: (id) => {
        count += 1;
        outcomes.remove(id);
      },
      deadLetter: (id) => outcomes.deadLetter(id),
    };
    const queue = createQueue(instrumented);
    await queue.run('/api/write', { actionId: 'press-1' });
    const first = count;
    for (let index = 2; index <= 300; index += 1) {
      await queue.run('/api/write', { actionId: `press-${index}` });
    }
    count = 0;
    await queue.run('/api/write', { actionId: 'press-301' });
    const last = count;
    expect(last).toBe(first);
    expect(last).toBeLessThanOrEqual(2);
  });

  it('honours completed and failed predecessors after restart', async () => {
    const queue = createQueue();
    await queue.run('/api/write', { actionId: 'completed' });
    await queue.run('/api/fail', { actionId: 'failed' });
    dispatch.mockClear();
    const restarted = createQueue();
    await restarted.run('/api/successor', {
      actionId: 'successor',
      predecessorActionId: 'completed',
    });
    const failure = await restarted.run('/api/blocked', {
      actionId: 'blocked',
      predecessorActionId: 'failed',
    });
    expect(dispatch.mock.calls.map(([path]) => path)).toEqual([
      '/api/successor',
    ]);
    expect(failure).toMatchObject({
      statusCode: 409,
      body: { error: 'Predecessor operation failed' },
    });
  });

  it('preserves outcomes when a partial temporary file remains after a crash', async () => {
    const path = join(directory, 'outcomes.jsonl');
    const queue = createQueue();
    await queue.run('/api/write', { actionId: 'before-crash' });
    const before = outcomes.list();
    writeFileSync(
      `${path}.${process.pid}.123e4567-e89b-12d3-a456-426614174000.tmp`,
      '{"truncated":',
    );
    const restarted = createQueue();
    expect(outcomes.list()).toEqual(before);
    await restarted.run('/api/write', { actionId: 'after-crash' });
    const after = outcomes.list();
    expect(after).toEqual(expect.arrayContaining(before));
    expect(after).toHaveLength(before.length + 1);
    expect(
      createFilePressedOperationOutcomeStore({
        filePath: path,
        now: () => now,
      }).list(),
    ).toEqual(after);
  });
});
