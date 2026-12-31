import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RateLimitWriteQueue } from '../../repositories/issue/rateLimitWriteQueue';
import { createFilePressedOperationOutcomeStore } from './pressedOperationOutcomeStore';

describe('pressed operation outcome store', () => {
  let directory: string;
  let filePath: string;
  let now: Date;

  const createStore = (legacyFilePath?: string): RateLimitWriteQueue =>
    createFilePressedOperationOutcomeStore({
      filePath,
      now: () => now,
      legacyFilePath,
    });

  const record = (id: string, completedAt = '2026-01-01T00:00:00.000Z') => ({
    id,
    method: 'outcome',
    tokenKey: '',
    args: ['completed'],
    enqueuedAt: completedAt,
    rateLimitResetAt: null,
    resendAttempts: 0,
    completedAt,
  });

  beforeEach(() => {
    directory = fs.mkdtempSync(join(tmpdir(), 'pressed-outcome-store-'));
    filePath = join(directory, 'outcomes.jsonl');
    now = new Date('2026-01-01T00:00:00.000Z');
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('persists appended records as JSON lines across restart', () => {
    const items = [record('a'), record('b')];
    const store = createStore();
    for (const item of items) store.append(item);

    expect(
      fs
        .readFileSync(filePath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line): unknown => JSON.parse(line)),
    ).toEqual(items);
    expect(createStore().list()).toEqual(items);
  });

  it('recovers complete records after a truncated append and persists later appends', () => {
    const items = [record('a'), record('b')];
    const store = createStore();
    for (const item of items) store.append(item);
    fs.appendFileSync(filePath, '{"id":"partial"');

    const restarted = createStore();
    expect(restarted.list()).toEqual(items);
    const later = record('c');
    restarted.append(later);
    expect(createStore().list()).toEqual([...items, later]);
  });

  it('loads records from the legacy JSON array', () => {
    const legacyFilePath = join(directory, 'legacy.json');
    const item = record('a');
    fs.writeFileSync(legacyFilePath, JSON.stringify([item]));

    expect(createStore(legacyFilePath).list()).toEqual([item]);
  });

  it.each([
    {
      elapsed: 29 * 24 * 60 * 60 * 1000 + 23 * 60 * 60 * 1000 + 59 * 60 * 1000,
      present: true,
    },
    { elapsed: 30 * 24 * 60 * 60 * 1000 + 1, present: false },
  ])(
    'retains only unexpired records after $elapsed ms, including restart',
    ({ elapsed, present }) => {
      const item = record('a');
      const store = createStore();
      store.append(item);
      now = new Date(now.getTime() + elapsed);
      const expected = present ? [item] : [];

      expect(store.list()).toEqual(expected);
      expect(createStore().list()).toEqual(expected);
    },
  );

  it('lists and updates from memory and appends only the new JSON line', () => {
    const store = createStore();
    const items = Array.from({ length: 300 }, (_, index) =>
      record(`item-${index}`),
    );
    for (const item of items) store.append(item);
    fs.chmodSync(filePath, 0o200);
    try {
      const sizeBeforeList = fs.statSync(filePath).size;
      for (let index = 0; index < 300; index++) store.list();
      expect(fs.statSync(filePath).size).toBe(sizeBeforeList);
      for (let index = 0; index < 300; index++) {
        store.update({ ...items[0], resendAttempts: 1 });
      }

      const newItem = record('new-item');
      const before = fs.statSync(filePath).size;
      store.append(newItem);
      fs.chmodSync(filePath, 0o600);
      expect(fs.statSync(filePath).size - before).toBe(
        Buffer.byteLength(`${JSON.stringify(newItem)}\n`),
      );
    } finally {
      fs.chmodSync(filePath, 0o600);
    }
  });
});
