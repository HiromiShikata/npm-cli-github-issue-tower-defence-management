import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'jest-mock-extended';
import {
  ACTION_RESULTS_FILE_NAME,
  readConsoleActionRecords,
} from './consoleActionResultStore';
import {
  readStoredActionRecordFor,
  type ConsoleOperationContext,
} from './consoleOperationApi';

const recordedAtMs = Date.parse('2026-01-01T00:00:00Z');
const completed = {
  recordedAtMs,
  statusCode: 200,
  body: { ok: true, actionId: 'target' },
};
const pending = {
  recordedAtMs,
  statusCode: 500,
  body: {
    ok: false,
    issueCreationPending: true,
    effectiveTitle: 'Task',
    createdFrom: '2026-01-01T00:00:00.000Z',
    assignee: 'octocat',
  },
};

describe('console action record lookup', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'action-lookup-'));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });

  it('does constant work for 300 lookups in stores of 1 and 301 records', () => {
    jest.spyOn(Date, 'now').mockReturnValue(recordedAtMs);
    const measure = (unrelated: number) => {
      const records = Object.fromEntries(
        Array.from({ length: unrelated }, (_, index) => [
          `other-${index}`,
          completed,
        ]),
      );
      writeFileSync(
        join(directory, ACTION_RESULTS_FILE_NAME),
        JSON.stringify({ target: completed, ...records }),
      );
      const context = mock<ConsoleOperationContext>();
      context.consoleDataOutputDir = directory;
      const keys = jest.spyOn(Object, 'keys');
      const entries = jest.spyOn(Object, 'entries');
      const measurements: number[] = [];
      for (let index = 0; index < 300; index += 1) {
        keys.mockClear();
        entries.mockClear();
        const result = readStoredActionRecordFor(context, 'target');
        const sizes = [...keys.mock.calls, ...entries.mock.calls].map(
          ([value]) => Reflect.ownKeys(value).length,
        );
        measurements.push(Math.max(0, ...sizes));
        expect(result?.body.actionId).toBe('target');
      }
      keys.mockRestore();
      entries.mockRestore();
      return measurements;
    };
    const small = measure(0);
    const large = measure(300);
    expect(small.every((size) => size <= 1)).toBe(true);
    expect(large.every((size) => size <= 1)).toBe(true);
    expect(large).toEqual(small);
  });

  it.each([
    [23 * 60 + 59, true],
    [24 * 60 + 1, false],
  ])('reads a completed record at %i minutes: %s', (elapsed, expected) => {
    writeFileSync(
      join(directory, ACTION_RESULTS_FILE_NAME),
      JSON.stringify({ target: completed }),
    );
    expect(
      readConsoleActionRecords(directory, recordedAtMs + elapsed * 60_000)
        .target,
    ).toEqual(expected ? completed : undefined);
  });

  it('reads a pending intent after 48 hours', () => {
    writeFileSync(
      join(directory, ACTION_RESULTS_FILE_NAME),
      JSON.stringify({ pending }),
    );
    expect(
      readConsoleActionRecords(directory, recordedAtMs + 48 * 60 * 60_000)
        .pending,
    ).toEqual(pending);
  });
});
