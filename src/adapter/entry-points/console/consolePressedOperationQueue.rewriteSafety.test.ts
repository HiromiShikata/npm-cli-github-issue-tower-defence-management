import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { createFileRateLimitWriteQueue } from '../../repositories/issue/rateLimitWriteQueue';
import { readConsoleActionRecords } from './consoleActionResultStore';
import { createConsolePressedOperationQueue } from './consolePressedOperationQueue';
import { createFilePressedOperationOutcomeStore } from './pressedOperationOutcomeStore';

const hour = 60 * 60 * 1000;
const day = 24 * hour;
const later = {
  actionId: 'later',
  acceptsInProgress: true,
  predecessorActionId: 'earlier',
  text: 'later body',
};
const immediate =
  jest.requireActual<typeof import('node:timers')>('node:timers').setImmediate;
const settle = async () => {
  for (let i = 0; i < 100; i++)
    await new Promise<void>((resolve) => immediate(resolve));
};

describe('outcome rewrite safety for a predecessor press', () => {
  let directory: string;
  let now: Date;
  beforeEach(() => {
    directory = fs.mkdtempSync(join(tmpdir(), 'outcome-rewrite-'));
    now = new Date('2026-02-01T00:00:00Z');
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const record = (id: string, time: Date) => ({
    id,
    method: 'outcome',
    tokenKey: '',
    args: ['completed'],
    enqueuedAt: time.toISOString(),
    completedAt: time.toISOString(),
    rateLimitResetAt: null,
    resendAttempts: 0,
  });
  const seed = (count: number, filePath: string) => {
    const records = Array.from({ length: count }, (_, index) =>
      record(
        index === 0 ? 'earlier' : `seed-${index}`,
        new Date(now.getTime() - Math.floor(index / 300) * day),
      ),
    ).reverse();
    fs.writeFileSync(
      filePath,
      records.map((item) => JSON.stringify(item)).join('\n') + '\n',
    );
    return records;
  };
  const store = (filePath: string) =>
    createFilePressedOperationOutcomeStore({ filePath, now: () => now });
  const queue = (outcomes: ReturnType<typeof store>, name: string) =>
    createConsolePressedOperationQueue({
      queue: createFileRateLimitWriteQueue(join(directory, `${name}.json`)),
      outcomes,
      now: () => now,
      log: () => {},
      readStoredActionRecord: (id) =>
        readConsoleActionRecords(directory, now.getTime())[id] ?? null,
      dispatch: async () => ({ statusCode: 200, body: { ok: true } }),
    });
  const temporaryFiles = (filePath: string) =>
    fs
      .readdirSync(directory)
      .filter(
        (name) =>
          name.startsWith(`${basename(filePath)}.`) && name.endsWith('.tmp'),
      );
  const unexpired = <T extends { completedAt: string }>(records: T[]) =>
    records.filter(
      (item) => now.getTime() - Date.parse(item.completedAt) < 30 * day,
    );

  it.each([
    ['before rewrite', 0],
    ['after rewrite and expiry', 2 * day + hour],
  ])('keeps outcome reads and writes constant %s', async (_label, elapsed) => {
    const measurements = [];
    for (const count of [300, 9000]) {
      const filePath = join(directory, `outcomes-${count}.jsonl`);
      seed(count, filePath);
      const outcomes = store(filePath);
      const press = queue(outcomes, `pressed-${count}`);
      const list = jest.spyOn(outcomes, 'list');
      const append = jest.spyOn(outcomes, 'append');
      const update = jest.spyOn(outcomes, 'update');
      const remove = jest.spyOn(outcomes, 'remove');
      now = new Date('2026-02-01T00:00:00Z');
      now = new Date(now.getTime() + elapsed);
      const response = await press.run('/api/triage', later);
      const content = fs.readFileSync(filePath, 'utf8');
      measurements.push({
        count,
        read: list.mock.results.reduce(
          (sum, result) =>
            sum + (Array.isArray(result.value) ? result.value.length : 0),
          0,
        ),
        writes:
          append.mock.calls.length +
          update.mock.calls.length +
          remove.mock.calls.length,
        deletions: content
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
          .filter((item) => item.deleted === true).length,
        status: response.statusCode,
      });
      now = new Date('2026-02-01T00:00:00Z');
    }
    console.log('C1 store counts', _label, JSON.stringify(measurements));
    expect(measurements.map((m) => m.status)).toEqual([200, 200]);
    expect(measurements.map((m) => m.deletions)).toEqual([0, 0]);
    expect({
      read: measurements[1].read,
      writes: measurements[1].writes,
    }).toEqual({ read: measurements[0].read, writes: measurements[0].writes });
  });

  it('keeps synchronous writeSync calls constant immediately after rewrite becomes due', async () => {
    const measurements = [];
    for (const count of [300, 9000]) {
      now = new Date('2026-02-01T00:00:00Z');
      const filePath = join(directory, `outcomes-${count}.jsonl`);
      seed(count, filePath);
      const press = queue(store(filePath), `pressed-${count}`);
      now = new Date(now.getTime() + hour + 1);
      const writes = jest.spyOn(
        jest.requireActual<typeof import('node:fs')>('node:fs'),
        'writeSync',
      );
      const response = await press.run('/api/triage', later);
      measurements.push({
        count,
        writeSync: writes.mock.calls.length,
        status: response.statusCode,
      });
      writes.mockRestore();
    }
    console.log('C1 writeSync counts', JSON.stringify(measurements));
    expect(measurements.map((m) => m.status)).toEqual([200, 200]);
    expect(measurements[1].writeSync).toBe(measurements[0].writeSync);
  });

  it('retains an outcome appended while a rewrite is running after reload', async () => {
    const filePath = join(directory, 'outcomes.jsonl');
    seed(9000, filePath);
    const outcomes = store(filePath);
    const press = queue(outcomes, 'pressed');
    now = new Date(now.getTime() + hour + 1);
    await press.run('/api/triage', later);
    outcomes.append(record('during-rewrite', now));
    await settle();
    const restarted = store(filePath);
    queue(restarted, 'restarted');
    expect(restarted.list().map((item) => item.id)).toEqual(
      expect.arrayContaining(['later', 'during-rewrite']),
    );
  });

  it.each([
    'partial temporary file',
    'complete temporary file',
    'completed rewrite',
  ])('reloads all unexpired records after stop at %s', async (state) => {
    const filePath = join(directory, 'outcomes.jsonl');
    const records = seed(9000, filePath);
    const outcomes = store(filePath);
    const press = queue(outcomes, 'pressed');
    now = new Date(now.getTime() + 2 * day + hour);
    if (state === 'partial temporary file')
      fs.writeFileSync(`${filePath}.interrupted.tmp`, '{"id":"partial');
    if (state === 'complete temporary file')
      fs.writeFileSync(
        `${filePath}.interrupted.tmp`,
        records.map((item) => JSON.stringify(item)).join('\n') + '\n',
      );
    if (state === 'completed rewrite') {
      expect((await press.run('/api/triage', later)).statusCode).toBe(200);
      await settle();
      records.push(record('later', now));
    }
    expect(store(filePath).list()).toEqual(unexpired(records));
  });

  it('leaves no timers and reloads all unexpired outcomes when stopped after a rewrite', async () => {
    jest.useFakeTimers();
    const filePath = join(directory, 'outcomes.jsonl');
    const records = seed(9000, filePath);
    const outcomes = store(filePath);
    const press = queue(outcomes, 'pressed');
    now = new Date(now.getTime() + 2 * day + hour);
    expect((await press.run('/api/triage', later)).statusCode).toBe(200);
    const timersAfterPress = jest.getTimerCount();
    await settle();
    const timersAfterSettle = jest.getTimerCount();
    records.push(record('later', now));
    expect([timersAfterPress, timersAfterSettle]).toEqual([0, 0]);
    expect(store(filePath).list()).toEqual(unexpired(records));
  });
});
