import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  ACTION_RESULTS_FILE_NAME,
  type ConsoleActionRecord,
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

describe('console action result store read cache', () => {
  let consoleDataOutputDir: string;

  beforeEach(() => {
    consoleDataOutputDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-action-result-store-read-cache-'),
    );
  });

  afterEach(() => {
    fs.rmSync(consoleDataOutputDir, { recursive: true, force: true });
  });

  it('does not read unchanged results file contents again', () => {
    const actionRecord = record(nowMs);
    const filePath = path.join(consoleDataOutputDir, ACTION_RESULTS_FILE_NAME);
    fs.writeFileSync(filePath, JSON.stringify({ 'action-1': actionRecord }));
    const readFileSyncMock = jest.mocked(fs.readFileSync);

    expect(readConsoleActionRecords(consoleDataOutputDir, nowMs)).toEqual({
      'action-1': actionRecord,
    });
    readFileSyncMock.mockClear();

    expect(readConsoleActionRecords(consoleDataOutputDir, nowMs)).toEqual({
      'action-1': actionRecord,
    });
    expect(
      readFileSyncMock.mock.calls.filter(([readPath]) => readPath === filePath),
    ).toHaveLength(0);
  });

  it('returns a written record without reading results file contents again', () => {
    const actionRecord = record(nowMs);
    writeConsoleActionRecord(
      consoleDataOutputDir,
      'action-1',
      actionRecord,
      nowMs,
    );
    const readFileSyncMock = jest.mocked(fs.readFileSync);
    readFileSyncMock.mockClear();

    expect(readConsoleActionRecords(consoleDataOutputDir, nowMs)).toEqual({
      'action-1': actionRecord,
    });
    expect(readFileSyncMock).not.toHaveBeenCalled();
  });

  it.each<{
    name: string;
    changeFile: (filePath: string) => void;
    expected: Record<string, ConsoleActionRecord>;
  }>([
    {
      name: 'rewritten',
      changeFile: (filePath: string) => {
        fs.writeFileSync(
          filePath,
          JSON.stringify({ 'action-2': record(nowMs) }),
        );
      },
      expected: { 'action-2': record(nowMs) },
    },
    {
      name: 'deleted',
      changeFile: (filePath: string) => fs.rmSync(filePath),
      expected: {},
    },
  ])(
    'reads an externally $name results file on the next lookup',
    ({ changeFile, expected }) => {
      const filePath = path.join(
        consoleDataOutputDir,
        ACTION_RESULTS_FILE_NAME,
      );
      fs.writeFileSync(filePath, JSON.stringify({ 'action-1': record(nowMs) }));
      const readFileSyncMock = jest.mocked(fs.readFileSync);
      readConsoleActionRecords(consoleDataOutputDir, nowMs);
      readFileSyncMock.mockClear();

      changeFile(filePath);

      expect(readConsoleActionRecords(consoleDataOutputDir, nowMs)).toEqual(
        expected,
      );
      expect(
        readFileSyncMock.mock.calls.filter(
          ([readPath]) => readPath === filePath,
        ),
      ).toHaveLength(1);
    },
  );

  it('does not expose mutable cached records to the next lookup', () => {
    const actionRecord = record(nowMs);
    fs.writeFileSync(
      path.join(consoleDataOutputDir, ACTION_RESULTS_FILE_NAME),
      JSON.stringify({ 'action-1': actionRecord }),
    );

    const firstLookup = readConsoleActionRecords(consoleDataOutputDir, nowMs);
    firstLookup['action-1'].body = { ok: false };

    expect(readConsoleActionRecords(consoleDataOutputDir, nowMs)).toEqual({
      'action-1': actionRecord,
    });
  });

  it('keeps records at the retention boundary and drops older completed records', () => {
    const retentionMs = 24 * 60 * 60 * 1000;
    const boundaryRecord = record(nowMs - retentionMs);
    const expiredRecord: ConsoleActionRecord = {
      recordedAtMs: nowMs - retentionMs - 1,
      statusCode: 200,
      body: { ok: true, issueUrl: 'https://github.com/example/repo/issues/1' },
    };
    fs.writeFileSync(
      path.join(consoleDataOutputDir, ACTION_RESULTS_FILE_NAME),
      JSON.stringify({ boundary: boundaryRecord, expired: expiredRecord }),
    );

    expect(readConsoleActionRecords(consoleDataOutputDir, nowMs)).toEqual({
      boundary: boundaryRecord,
    });
  });
});
