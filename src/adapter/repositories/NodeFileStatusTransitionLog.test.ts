import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { StatusTransitionRecord } from '../../domain/entities/StatusTransition';
import { NodeFileStatusTransitionLog } from './NodeFileStatusTransitionLog';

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
});
