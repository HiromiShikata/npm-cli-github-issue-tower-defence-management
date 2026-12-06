import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  ACTION_RESULT_LIMIT,
  ACTION_RESULT_RETENTION_MS,
  ACTION_RESULTS_FILE_NAME,
  type ConsoleActionRecord,
  createdIssueListingNotBeforeMsOf,
  readConsoleActionRecords,
  writeConsoleActionRecord,
} from './consoleActionResultStore';

jest.mock('fs', () => {
  const actual = jest.requireActual<typeof import('fs')>('fs');
  return { ...actual, readFileSync: jest.fn(actual.readFileSync) };
});

const nowMs = Date.parse('2026-01-02T00:00:00.000Z');

const record = (recordedAtMs: number): ConsoleActionRecord => ({
  recordedAtMs,
  statusCode: 200,
  body: { ok: true },
});

const completedRecord = (recordedAtMs: number): ConsoleActionRecord => ({
  recordedAtMs,
  statusCode: 200,
  body: { ok: true, issueUrl: 'https://github.com/example/repo/issues/1' },
});

describe('console action result store', () => {
  let consoleDataOutputDir: string;
  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    consoleDataOutputDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-action-result-store-'),
    );
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    fs.rmSync(consoleDataOutputDir, { recursive: true, force: true });
  });

  it('reads record stores according to their contents and retention boundary', () => {
    const cases: Array<{
      name: string;
      contents?: string;
      expected: Record<string, ConsoleActionRecord>;
      errorCount: number;
    }> = [
      {
        name: 'missing store file',
        expected: {},
        errorCount: 0,
      },
      {
        name: 'corrupt JSON store file',
        contents: '{',
        expected: {},
        errorCount: 1,
      },
      {
        name: 'non-object top-level value',
        contents: JSON.stringify([]),
        expected: {},
        errorCount: 1,
      },
      {
        name: 'invalid entries mixed with valid entries',
        contents: JSON.stringify({
          invalid: { recordedAtMs: nowMs, statusCode: '200', body: {} },
          valid: record(nowMs),
        }),
        expected: { valid: record(nowMs) },
        errorCount: 1,
      },
      {
        name: 'expired entries and entries at the retention boundary',
        contents: JSON.stringify({
          expired: completedRecord(nowMs - ACTION_RESULT_RETENTION_MS - 1),
          boundary: completedRecord(nowMs - ACTION_RESULT_RETENTION_MS),
        }),
        expected: {
          boundary: completedRecord(nowMs - ACTION_RESULT_RETENTION_MS),
        },
        errorCount: 0,
      },
    ];

    for (const testCase of cases) {
      fs.rmSync(consoleDataOutputDir, { recursive: true, force: true });
      fs.mkdirSync(consoleDataOutputDir, { recursive: true });
      if (testCase.contents !== undefined) {
        fs.writeFileSync(
          path.join(consoleDataOutputDir, ACTION_RESULTS_FILE_NAME),
          testCase.contents,
        );
      }
      consoleErrorSpy.mockClear();

      expect(readConsoleActionRecords(consoleDataOutputDir, nowMs)).toEqual(
        testCase.expected,
      );
      expect(consoleErrorSpy).toHaveBeenCalledTimes(testCase.errorCount);
    }
  });

  it('exports the configured retention and limit constants', () => {
    expect(ACTION_RESULTS_FILE_NAME).toBe('.console-action-results.json');
    expect(ACTION_RESULT_RETENTION_MS).toBe(24 * 60 * 60 * 1000);
    expect(ACTION_RESULT_LIMIT).toBe(1000);
  });

  it('writes a record that a subsequent read returns', () => {
    const actionRecord = record(nowMs);

    writeConsoleActionRecord(
      consoleDataOutputDir,
      'action-1',
      actionRecord,
      nowMs,
    );

    expect(readConsoleActionRecords(consoleDataOutputDir, nowMs)).toEqual({
      'action-1': actionRecord,
    });
  });

  it('retains a pending intent after the retention time has passed', () => {
    const pendingRecord: ConsoleActionRecord = {
      recordedAtMs: nowMs - ACTION_RESULT_RETENTION_MS - 1,
      statusCode: 500,
      body: { ok: false, issueCreated: false, error: 'create failed' },
    };
    fs.writeFileSync(
      path.join(consoleDataOutputDir, ACTION_RESULTS_FILE_NAME),
      JSON.stringify({ pending: pendingRecord }),
    );

    expect(readConsoleActionRecords(consoleDataOutputDir, nowMs)).toEqual({
      pending: pendingRecord,
    });
  });

  it.each([
    {
      name: 'incomplete placement record with issueUrl is retained',
      entry: {
        recordedAtMs: nowMs - 2 * ACTION_RESULT_RETENTION_MS,
        statusCode: 500,
        body: {
          ok: false,
          issueCreated: true,
          issueUrl: 'https://github.com/example/repo/issues/1',
          completedSteps: ['addIssueToProject'],
          failedStep: 'updateStory',
        },
      },
      retained: true,
    },
    {
      name: 'complete success record is pruned',
      entry: completedRecord(nowMs - 2 * ACTION_RESULT_RETENTION_MS),
      retained: false,
    },
    {
      name: 'pending intent without issueCreated or issueUrl is pruned',
      entry: {
        recordedAtMs: nowMs - 2 * ACTION_RESULT_RETENTION_MS,
        statusCode: 500,
        body: { ok: false, error: 'create failed' },
      },
      retained: false,
    },
  ])(
    'retention after a later write: $name',
    ({
      entry,
      retained,
    }: {
      entry: ConsoleActionRecord;
      retained: boolean;
    }) => {
      fs.writeFileSync(
        path.join(consoleDataOutputDir, ACTION_RESULTS_FILE_NAME),
        JSON.stringify({ aged: entry }),
      );

      writeConsoleActionRecord(
        consoleDataOutputDir,
        'later',
        record(nowMs),
        nowMs,
      );

      const expected = retained
        ? { aged: entry, later: record(nowMs) }
        : { later: record(nowMs) };
      expect(readConsoleActionRecords(consoleDataOutputDir, nowMs)).toEqual(
        expected,
      );
    },
  );

  it('drops expired entries when writing a record', () => {
    fs.writeFileSync(
      path.join(consoleDataOutputDir, ACTION_RESULTS_FILE_NAME),
      JSON.stringify({
        expired: record(nowMs - ACTION_RESULT_RETENTION_MS - 1),
      }),
    );

    writeConsoleActionRecord(
      consoleDataOutputDir,
      'current',
      record(nowMs),
      nowMs,
    );

    expect(readConsoleActionRecords(consoleDataOutputDir, nowMs)).toEqual({
      current: record(nowMs),
    });
  });

  it('keeps the most recent records when the limit is exceeded', () => {
    const initialRecords = Object.fromEntries(
      Array.from({ length: ACTION_RESULT_LIMIT + 1 }, (_, index) => [
        `action-${index}`,
        record(nowMs - ACTION_RESULT_LIMIT - 1 + index),
      ]),
    );
    fs.writeFileSync(
      path.join(consoleDataOutputDir, ACTION_RESULTS_FILE_NAME),
      JSON.stringify(initialRecords),
    );

    writeConsoleActionRecord(
      consoleDataOutputDir,
      'most-recent',
      record(nowMs),
      nowMs,
    );

    const stored = readConsoleActionRecords(consoleDataOutputDir, nowMs);
    expect(Object.keys(stored)).toHaveLength(ACTION_RESULT_LIMIT);
    expect(stored['action-0']).toBeUndefined();
    expect(stored['action-1']).toBeUndefined();
    expect(stored['action-2']).toEqual(record(nowMs - ACTION_RESULT_LIMIT + 1));
    expect(stored['action-1000']).toEqual(record(nowMs - 1));
    expect(stored['most-recent']).toEqual(record(nowMs));
  });

  it('leaves no temporary file after writing', () => {
    writeConsoleActionRecord(
      consoleDataOutputDir,
      'action-1',
      record(nowMs),
      nowMs,
    );

    expect(
      fs.existsSync(
        path.join(consoleDataOutputDir, `${ACTION_RESULTS_FILE_NAME}.tmp`),
      ),
    ).toBe(false);
  });

  it('logs and does not throw when writing cannot succeed', () => {
    const regularFilePath = path.join(consoleDataOutputDir, 'regular-file');
    fs.writeFileSync(regularFilePath, 'not a directory');

    expect(() =>
      writeConsoleActionRecord(
        regularFilePath,
        'action-1',
        record(nowMs),
        nowMs,
      ),
    ).not.toThrow();
    expect(consoleErrorSpy).toHaveBeenCalled();
  });

  it('surfaces a non-missing read error instead of dropping pending intents', () => {
    const filePath = path.join(consoleDataOutputDir, ACTION_RESULTS_FILE_NAME);
    const pendingIntent: ConsoleActionRecord = {
      recordedAtMs: nowMs,
      statusCode: 500,
      body: {
        ok: false,
        issueCreationPending: true,
        effectiveTitle: 'Task',
        createdFrom: '2026-01-02T00:00:00.000Z',
        assignee: 'octocat',
      },
    };
    const original = JSON.stringify({ 'intent-1': pendingIntent });
    fs.writeFileSync(filePath, original);
    const accessDenied = Object.assign(new Error('EACCES: permission denied'), {
      code: 'EACCES',
    });
    const readFileSyncMock = jest.mocked(fs.readFileSync);
    const denyRead = () => {
      throw accessDenied;
    };
    readFileSyncMock
      .mockImplementationOnce(denyRead)
      .mockImplementationOnce(denyRead);

    expect(() => readConsoleActionRecords(consoleDataOutputDir, nowMs)).toThrow(
      accessDenied,
    );
    expect(() =>
      writeConsoleActionRecord(
        consoleDataOutputDir,
        'action-2',
        record(nowMs),
        nowMs,
      ),
    ).toThrow(accessDenied);

    expect(fs.readFileSync(filePath, 'utf-8')).toBe(original);
    expect(
      writeConsoleActionRecord(
        consoleDataOutputDir,
        'action-2',
        record(nowMs),
        nowMs,
      ),
    ).toBe(true);
    expect(
      Object.keys(readConsoleActionRecords(consoleDataOutputDir, nowMs)).sort(),
    ).toEqual(['action-2', 'intent-1']);
  });
});

describe('createdIssueListingNotBeforeMsOf', () => {
  it('bounds the creator listing at the earlier of the stored record time or the retention window minus ten minutes and the time a valid queued age reaches back to minus one hour', () => {
    const minuteMs = 60 * 1000;
    const hourMs = 60 * minuteMs;
    const dayMs = 24 * hourMs;
    const marginMs = 10 * minuteMs;
    const clockStepToleranceMs = hourMs;
    const requestedAtMs = nowMs;
    const rows: Array<{
      label: string;
      priorRecordedAtMs: number | null;
      enqueuedAgeMs: unknown;
      expectedBoundMs: number;
    }> = [
      {
        label: 'no record and queued three days before the request',
        priorRecordedAtMs: null,
        enqueuedAgeMs: 3 * dayMs,
        expectedBoundMs: requestedAtMs - 3 * dayMs - clockStepToleranceMs,
      },
      {
        label: 'no record and queued one hour before the request',
        priorRecordedAtMs: null,
        enqueuedAgeMs: hourMs,
        expectedBoundMs: requestedAtMs - dayMs - marginMs,
      },
      {
        label: 'a record from two hours before the request and no queued age',
        priorRecordedAtMs: requestedAtMs - 2 * hourMs,
        enqueuedAgeMs: undefined,
        expectedBoundMs: requestedAtMs - 2 * hourMs - marginMs,
      },
      {
        label:
          'a record from two hours before the request and a queued age reaching before the record',
        priorRecordedAtMs: requestedAtMs - 2 * hourMs,
        enqueuedAgeMs: 2 * dayMs,
        expectedBoundMs: requestedAtMs - 2 * dayMs - clockStepToleranceMs,
      },
      {
        label:
          'a record from five minutes before the request and a queued age of six minutes',
        priorRecordedAtMs: requestedAtMs - 5 * minuteMs,
        enqueuedAgeMs: 6 * minuteMs,
        expectedBoundMs: requestedAtMs - 6 * minuteMs - clockStepToleranceMs,
      },
      {
        label: 'no record and a negative queued age',
        priorRecordedAtMs: null,
        enqueuedAgeMs: -hourMs,
        expectedBoundMs: requestedAtMs - dayMs - marginMs,
      },
      {
        label: 'no record and a queued age sent as a string',
        priorRecordedAtMs: null,
        enqueuedAgeMs: String(3 * dayMs),
        expectedBoundMs: requestedAtMs - dayMs - marginMs,
      },
      {
        label: 'no record and an infinite queued age',
        priorRecordedAtMs: null,
        enqueuedAgeMs: Number.POSITIVE_INFINITY,
        expectedBoundMs: requestedAtMs - dayMs - marginMs,
      },
      {
        label:
          'a record from two hours before the request and a negative queued age',
        priorRecordedAtMs: requestedAtMs - 2 * hourMs,
        enqueuedAgeMs: -hourMs,
        expectedBoundMs: requestedAtMs - 2 * hourMs - marginMs,
      },
      {
        label:
          'a record from two hours before the request and a queued age sent as a string',
        priorRecordedAtMs: requestedAtMs - 2 * hourMs,
        enqueuedAgeMs: String(2 * dayMs),
        expectedBoundMs: requestedAtMs - 2 * hourMs - marginMs,
      },
      {
        label:
          'a record from two hours before the request and an infinite queued age',
        priorRecordedAtMs: requestedAtMs - 2 * hourMs,
        enqueuedAgeMs: Number.POSITIVE_INFINITY,
        expectedBoundMs: requestedAtMs - 2 * hourMs - marginMs,
      },
    ];

    const results = rows.map((row) => ({
      label: row.label,
      boundMs: createdIssueListingNotBeforeMsOf(
        row.priorRecordedAtMs,
        requestedAtMs,
        row.enqueuedAgeMs,
      ),
    }));

    expect(results).toEqual(
      rows.map((row) => ({ label: row.label, boundMs: row.expectedBoundMs })),
    );
  });
});
