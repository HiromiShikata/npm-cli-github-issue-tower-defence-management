import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { StatusTransitionRecord } from '../../domain/entities/StatusTransition';
import { NodeFileStatusTransitionLog } from './NodeFileStatusTransitionLog';

const lockFilePathOf = (filePath: string): string => `${filePath}.lock`;

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const nonEmptyLineCountOf = (content: string): number =>
  content.split('\n').filter((line) => line.trim() !== '').length;

const issueUrl = 'https://github.com/example-owner/example-repo/issues/1';

const recordOne: StatusTransitionRecord = {
  issueUrl,
  fromStatus: 'Awaiting Owner',
  toStatus: 'Preparation',
  transitionedAt: '2026-01-05T10:00:00Z',
};
const recordTwo: StatusTransitionRecord = {
  issueUrl,
  fromStatus: 'Preparation',
  toStatus: 'Awaiting Owner',
  transitionedAt: '2026-01-05T11:00:00Z',
};
const recordThree: StatusTransitionRecord = {
  issueUrl,
  fromStatus: 'Awaiting Owner',
  toStatus: 'Done',
  transitionedAt: '2026-01-06T09:00:00Z',
};

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'status-transition-log-'));
});

afterEach(async () => {
  jest.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

describe('NodeFileStatusTransitionLog', () => {
  test('readAll returns the parsed records for each file content, skipping blank lines', async () => {
    const cases: {
      name: string;
      content: string;
      expected: StatusTransitionRecord[];
    }[] = [
      { name: 'empty file', content: '', expected: [] },
      { name: 'file with only blank lines', content: '\n\n  \n', expected: [] },
      {
        name: 'one record line with trailing newline',
        content: `${JSON.stringify(recordOne)}\n`,
        expected: [recordOne],
      },
      {
        name: 'records separated by blank lines keep file order',
        content: `\n${JSON.stringify(recordOne)}\n\n${JSON.stringify(recordTwo)}\n\n${JSON.stringify(recordThree)}\n`,
        expected: [recordOne, recordTwo, recordThree],
      },
    ];
    for (const testCase of cases) {
      const filePath = path.join(
        directory,
        `read-${cases.indexOf(testCase)}.jsonl`,
      );
      await writeFile(filePath, testCase.content, 'utf8');
      const result = await new NodeFileStatusTransitionLog(filePath).readAll();
      expect({ case: testCase.name, result }).toEqual({
        case: testCase.name,
        result: testCase.expected,
      });
    }
  });

  test('readAll returns an empty list when the file does not exist', async () => {
    const filePath = path.join(directory, 'missing', 'transitions.jsonl');
    const result = await new NodeFileStatusTransitionLog(filePath).readAll();
    expect(result).toEqual([]);
  });

  test('append creates missing parent directories and writes one JSON line per record with a trailing newline', async () => {
    const filePath = path.join(
      directory,
      'nested',
      'deeper',
      'transitions.jsonl',
    );
    const log = new NodeFileStatusTransitionLog(filePath);

    await log.append([recordOne, recordTwo]);

    const content = await readFile(filePath, 'utf8');
    expect(content).toBe(
      `${JSON.stringify(recordOne)}\n${JSON.stringify(recordTwo)}\n`,
    );
  });

  test('append adds to the end of existing content instead of overwriting it', async () => {
    const filePath = path.join(directory, 'transitions.jsonl');
    const log = new NodeFileStatusTransitionLog(filePath);

    await log.append([recordOne]);
    await log.append([recordTwo, recordThree]);

    expect(await log.readAll()).toEqual([recordOne, recordTwo, recordThree]);
  });

  test('append with an empty array leaves existing content unchanged', async () => {
    const filePath = path.join(directory, 'transitions.jsonl');
    const log = new NodeFileStatusTransitionLog(filePath);

    await log.append([recordOne]);
    const before = await readFile(filePath, 'utf8');
    await log.append([]);
    const after = await readFile(filePath, 'utf8');

    expect(after).toBe(before);
  });

  test('records appended and then read back are equal to the originals', async () => {
    const filePath = path.join(directory, 'transitions.jsonl');
    const log = new NodeFileStatusTransitionLog(filePath);

    await log.append([recordOne, recordTwo, recordThree]);

    expect(await log.readAll()).toEqual([recordOne, recordTwo, recordThree]);
  });

  test('two instances appending the same records concurrently leave each record in the file once and remove the lock file', async () => {
    const filePath = path.join(directory, 'concurrent', 'transitions.jsonl');
    const firstLog = new NodeFileStatusTransitionLog(filePath);
    const secondLog = new NodeFileStatusTransitionLog(filePath);
    expect(await firstLog.readAll()).toEqual([]);
    expect(await secondLog.readAll()).toEqual([]);

    await Promise.all([
      firstLog.append([recordOne, recordTwo]),
      secondLog.append([recordOne, recordTwo]),
    ]);

    const content = await readFile(filePath, 'utf8');
    expect({
      records: await firstLog.readAll(),
      lineCount: nonEmptyLineCountOf(content),
      lockFileExists: await stat(lockFilePathOf(filePath)).then(
        () => true,
        () => false,
      ),
    }).toEqual({
      records: [recordOne, recordTwo],
      lineCount: 2,
      lockFileExists: false,
    });
  });

  test('concurrent appends of overlapping records keep only the records not yet in the file', async () => {
    const filePath = path.join(directory, 'overlap', 'transitions.jsonl');
    const firstLog = new NodeFileStatusTransitionLog(filePath);
    const secondLog = new NodeFileStatusTransitionLog(filePath);

    await Promise.all([
      firstLog.append([recordOne, recordTwo]),
      secondLog.append([recordTwo, recordThree]),
    ]);

    const records = await firstLog.readAll();
    expect({
      count: records.length,
      distinctKeys: new Set(records.map((record) => JSON.stringify(record)))
        .size,
    }).toEqual({ count: 3, distinctKeys: 3 });
    expect(records).toEqual(
      expect.arrayContaining([recordOne, recordTwo, recordThree]),
    );
  });

  test('append waits while the lock file is held and writes the records once the lock file is removed', async () => {
    const filePath = path.join(directory, 'held', 'transitions.jsonl');
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(lockFilePathOf(filePath), '', 'utf8');
    const log = new NodeFileStatusTransitionLog(filePath);

    const pendingAppend = log.append([recordOne]);
    await sleep(100);
    const recordsWhileLockHeld = await log.readAll();
    await rm(lockFilePathOf(filePath));
    await pendingAppend;

    expect({
      recordsWhileLockHeld,
      recordsAfterRelease: await log.readAll(),
    }).toEqual({
      recordsWhileLockHeld: [],
      recordsAfterRelease: [recordOne],
    });
  });

  test('readAll returns the complete records before a partial final line with no trailing newline, and reports the skipped line to console.error', async () => {
    const filePath = path.join(directory, 'torn', 'transitions.jsonl');
    await mkdir(path.dirname(filePath), { recursive: true });
    const partialRecordLine = JSON.stringify(recordTwo).slice(0, 25);
    await writeFile(
      filePath,
      `${JSON.stringify(recordOne)}\n${partialRecordLine}`,
      'utf8',
    );
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const records = await new NodeFileStatusTransitionLog(filePath).readAll();

    const errorMessages = errorSpy.mock.calls.map((args) => args.join(' '));
    expect({ records, errorMessages }).toEqual({
      records: [recordOne],
      errorMessages: [expect.stringContaining(filePath)],
    });
  });

  test('readAll rejects with an error naming the line number when a complete invalid line sits before the last line', async () => {
    const filePath = path.join(directory, 'corrupt', 'transitions.jsonl');
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(
      filePath,
      `${JSON.stringify(recordOne)}\n{"issueUrl":\n${JSON.stringify(recordTwo)}\n`,
      'utf8',
    );

    await expect(
      new NodeFileStatusTransitionLog(filePath).readAll(),
    ).rejects.toThrow(/line 2\b/);
  });

  test('append removes a stale lock file older than 60 seconds, writes the records and leaves no lock file', async () => {
    const filePath = path.join(directory, 'stale', 'transitions.jsonl');
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(lockFilePathOf(filePath), '', 'utf8');
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
    await utimes(lockFilePathOf(filePath), fiveMinutesAgo, fiveMinutesAgo);
    const log = new NodeFileStatusTransitionLog(filePath);

    await log.append([recordOne]);

    expect({
      records: await log.readAll(),
      lockFileExists: await stat(lockFilePathOf(filePath)).then(
        () => true,
        () => false,
      ),
    }).toEqual({
      records: [recordOne],
      lockFileExists: false,
    });
  });

  test('append rejects with an error naming the lock file when a fresh lock is held for the whole retry window', async () => {
    const filePath = path.join(directory, 'fresh-lock', 'transitions.jsonl');
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(lockFilePathOf(filePath), '', 'utf8');
    const log = new NodeFileStatusTransitionLog(filePath);

    await expect(log.append([recordOne])).rejects.toThrow(
      lockFilePathOf(filePath),
    );
    expect(await log.readAll()).toEqual([]);
  }, 30000);
});
