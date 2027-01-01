import {
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import * as fsPromises from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

jest.mock('fs/promises', () => {
  const actual =
    jest.requireActual<typeof import('fs/promises')>('fs/promises');
  return {
    ...actual,
    stat: jest.fn(actual.stat),
    unlink: jest.fn(actual.unlink),
  };
});

import {
  FileSystemWorkerToolCallRepository,
  WORKER_LOG_MAX_LINE_BYTES,
  WORKER_TOOL_CALL_WINDOW_MS,
} from './FileSystemWorkerToolCallRepository';

const nowMs = Date.parse('2026-12-30T12:00:00.000Z');

const runWithTemporaryDirectory = async (
  run: (directory: string) => Promise<void> | void,
): Promise<void> => {
  const directory = mkdtempSync(join(tmpdir(), 'worker-tool-call-counter-'));
  try {
    await run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

const logLine = (time: string, key = 'tool_result'): string =>
  JSON.stringify({ written_at: time, [key]: true });

const repository = (
  directory: string,
  reportError?: (message: string) => void,
) =>
  new FileSystemWorkerToolCallRepository({
    logDirectory: directory,
    stateFilePath: join(directory, 'state.json'),
    reportError,
  });

describe('FileSystemWorkerToolCallRepository', () => {
  it.each([
    {
      name: 'uses written_at and the last machine line',
      content:
        [
          'aw phase log-opened run-old old-host',
          logLine('2026-12-30T11:30:00.000Z'),
          'aw phase log-opened run-new new-host',
          logLine('2026-12-30T11:45:00.000Z'),
        ].join('\n') + '\n',
      expected: new Map([['new-host', 2]]),
    },
    {
      name: 'uses timestamp when written_at is absent',
      content:
        'aw phase log-opened run host-a\n' +
        JSON.stringify({
          timestamp: '2026-12-30T11:45:00.000Z',
          tool_result: true,
        }) +
        '\n',
      expected: new Map([['host-a', 1]]),
    },
    {
      name: 'does not count a log without a machine line',
      content: logLine('2026-12-30T11:45:00.000Z') + '\n',
      expected: new Map(),
    },
  ])('$name', async ({ content, expected }) => {
    await runWithTemporaryDirectory(async (directory) => {
      writeFileSync(join(directory, 'worker.log'), content);

      await expect(
        repository(directory).countByHostname(nowMs),
      ).resolves.toEqual(expected);
    });
  });

  it.each([
    ['inside the lower boundary', nowMs - WORKER_TOOL_CALL_WINDOW_MS + 1, 1],
    ['at now', nowMs, 1],
    ['at the lower boundary', nowMs - WORKER_TOOL_CALL_WINDOW_MS, 0],
    ['after now', nowMs + 1, 0],
    ['without a time', null, 0],
  ])(
    'counts only a %s timestamp in the window',
    async (_name, time, expected) => {
      await runWithTemporaryDirectory(async (directory) => {
        const line =
          time === null
            ? JSON.stringify({ tool_result: true })
            : logLine(new Date(time).toISOString());
        writeFileSync(
          join(directory, 'worker.log'),
          `aw phase log-opened run host\n${line}\n`,
        );

        await expect(
          repository(directory).countByHostname(nowMs),
        ).resolves.toEqual(new Map(expected === 0 ? [] : [['host', expected]]));
      });
    },
  );

  it('counts only appended tool results after the first call and survives restart', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      const logPath = join(directory, 'worker.log');
      writeFileSync(
        logPath,
        'aw phase log-opened run host\n' +
          logLine('2026-12-30T11:30:00.000Z') +
          '\n',
      );
      const firstRepository = repository(directory);
      await expect(firstRepository.countByHostname(nowMs)).resolves.toEqual(
        new Map([['host', 1]]),
      );

      writeFileSync(
        logPath,
        logLine('2026-12-30T11:10:00.000Z') +
          '\n' +
          logLine('2026-12-30T11:20:00.000Z') +
          '\n',
        { flag: 'a' },
      );
      await expect(firstRepository.countByHostname(nowMs)).resolves.toEqual(
        new Map([['host', 3]]),
      );
      await expect(
        repository(directory).countByHostname(nowMs),
      ).resolves.toEqual(new Map([['host', 3]]));
    });
  });

  it('does not count a partial last line until its newline is written', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      const logPath = join(directory, 'worker.log');
      writeFileSync(
        logPath,
        'aw phase log-opened run host\n' + logLine('2026-12-30T11:30:00.000Z'),
      );
      const workerRepository = repository(directory);

      await expect(workerRepository.countByHostname(nowMs)).resolves.toEqual(
        new Map(),
      );
      writeFileSync(logPath, '\n', { flag: 'a' });
      await expect(workerRepository.countByHostname(nowMs)).resolves.toEqual(
        new Map([['host', 1]]),
      );
    });
  });

  it('counts long lines across read chunks and waits for a trailing newline', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      const logPath = join(directory, 'worker.log');
      const longToolResultLine = `${logLine('2026-12-30T11:30:00.000Z')}\n`;
      const paddedToolResultLine = `${JSON.stringify({
        written_at: '2026-12-30T11:30:00.000Z',
        tool_result: true,
        padding: 'x'.repeat(700 * 1024),
      })}\n`;
      writeFileSync(
        logPath,
        'aw phase log-opened run host\n' +
          paddedToolResultLine +
          paddedToolResultLine +
          longToolResultLine.slice(0, -1),
      );
      const workerRepository = repository(directory);

      await expect(workerRepository.countByHostname(nowMs)).resolves.toEqual(
        new Map([['host', 2]]),
      );
      writeFileSync(logPath, '\n', { flag: 'a' });
      await expect(workerRepository.countByHostname(nowMs)).resolves.toEqual(
        new Map([['host', 3]]),
      );
    });
  });

  it('resets state when a log is truncated and counts only its new content', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      const logPath = join(directory, 'worker.log');
      writeFileSync(
        logPath,
        'aw phase log-opened run host\n' +
          logLine('2026-12-30T11:30:00.000Z') +
          '\n' +
          logLine('2026-12-30T11:01:00.000Z') +
          '\n',
      );
      const workerRepository = repository(directory);
      await expect(workerRepository.countByHostname(nowMs)).resolves.toEqual(
        new Map([['host', 2]]),
      );

      writeFileSync(
        logPath,
        'aw phase log-opened run host\n' +
          logLine('2026-12-30T11:02:00.000Z') +
          '\n',
      );
      await expect(workerRepository.countByHostname(nowMs)).resolves.toEqual(
        new Map([['host', 1]]),
      );
    });
  });

  it('does not count a renamed log twice', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      const originalPath = join(directory, 'worker.log');
      writeFileSync(
        originalPath,
        'aw phase log-opened run host\n' +
          logLine('2026-12-30T11:30:00.000Z') +
          '\n',
      );
      const workerRepository = repository(directory);
      await expect(workerRepository.countByHostname(nowMs)).resolves.toEqual(
        new Map([['host', 1]]),
      );

      renameSync(originalPath, join(directory, 'renamed.log'));
      await expect(workerRepository.countByHostname(nowMs)).resolves.toEqual(
        new Map([['host', 1]]),
      );
    });
  });

  it('skips an oversize line, reports it once, and counts the following line', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      const errors: string[] = [];
      const oversizeLine = 'x'.repeat(WORKER_LOG_MAX_LINE_BYTES + 1);
      writeFileSync(
        join(directory, 'worker.log'),
        'aw phase log-opened run host\n' +
          oversizeLine +
          '\n' +
          logLine('2026-12-30T11:30:00.000Z') +
          '\n',
      );

      await expect(
        repository(directory, (message) =>
          errors.push(message),
        ).countByHostname(nowMs),
      ).resolves.toEqual(new Map([['host', 1]]));
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('worker.log');
      expect(errors[0]).toContain(String(Buffer.byteLength(oversizeLine)));
    });
  });

  it('ignores non-log files', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      const content =
        'aw phase log-opened run host\n' +
        logLine('2026-12-30T11:30:00.000Z') +
        '\n';
      writeFileSync(join(directory, 'worker.log.gz'), content);
      writeFileSync(join(directory, 'worker.txt'), content);

      await expect(
        repository(directory).countByHostname(nowMs),
      ).resolves.toEqual(new Map());
    });
  });

  it('does not read a log whose mtime is older than the window', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      const logPath = join(directory, 'worker.log');
      writeFileSync(
        logPath,
        'aw phase log-opened run host\n' +
          logLine('2026-12-30T11:59:59.999Z') +
          '\n',
      );
      const oldTime = new Date(nowMs - WORKER_TOOL_CALL_WINDOW_MS);
      utimesSync(logPath, oldTime, oldTime);

      await expect(
        repository(directory).countByHostname(nowMs),
      ).resolves.toEqual(new Map());
    });
  });

  it('replaces corrupt state, reports it once, and counts the logs', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      const statePath = join(directory, 'state.json');
      writeFileSync(statePath, '{not json');
      writeFileSync(
        join(directory, 'worker.log'),
        'aw phase log-opened run host\n' +
          logLine('2026-12-30T11:30:00.000Z') +
          '\n',
      );
      const errors: string[] = [];

      await expect(
        repository(directory, (message) =>
          errors.push(message),
        ).countByHostname(nowMs),
      ).resolves.toEqual(new Map([['host', 1]]));
      expect(errors).toHaveLength(1);
      expect((): unknown =>
        JSON.parse(readFileSync(statePath, 'utf8')),
      ).not.toThrow();
    });
  });

  it('serializes concurrent calls on the same state file without double counting', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      writeFileSync(
        join(directory, 'worker.log'),
        'aw phase log-opened run host\n' +
          logLine('2026-12-30T11:30:00.000Z') +
          '\n',
      );
      const counts = await Promise.all([
        repository(directory).countByHostname(nowMs),
        repository(directory).countByHostname(nowMs),
      ]);

      expect(counts[0]).toEqual(new Map([['host', 1]]));
      expect(counts[1]).toEqual(new Map([['host', 1]]));
    });
  });

  it('rejects when the log directory cannot be read', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      const missingDirectory = join(directory, 'missing');

      await expect(
        repository(missingDirectory).countByHostname(nowMs),
      ).rejects.toThrow();
    });
  });

  it('retains a future tool result for a later measurement', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      const logPath = join(directory, 'worker.log');
      writeFileSync(
        logPath,
        'aw phase log-opened run host\n' +
          logLine(new Date(nowMs + 1).toISOString()) +
          '\n',
      );
      const workerRepository = repository(directory);

      await expect(workerRepository.countByHostname(nowMs)).resolves.toEqual(
        new Map(),
      );
      await expect(
        workerRepository.countByHostname(nowMs + 2),
      ).resolves.toEqual(new Map([['host', 1]]));
    });
  });

  it('counts a log written in the window whatever launch time its name gives', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      writeFileSync(
        join(directory, 'renamed-worker_20261001_000000.log'),
        'aw phase log-opened run host-renamed\n' +
          logLine('2026-12-30T11:30:00.000Z') +
          '\n',
      );

      await expect(
        repository(directory).countByHostname(nowMs),
      ).resolves.toEqual(new Map([['host-renamed', 1]]));
    });
  });

  it('checks every log without awaiting a stat per file', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      const staleTime = new Date(nowMs - WORKER_TOOL_CALL_WINDOW_MS - 1000);
      for (let index = 0; index < 2000; index++) {
        const stalePath = join(directory, `stale-${index}_20261201_000000.log`);
        writeFileSync(
          stalePath,
          'aw phase log-opened run host-stale\n' +
            logLine('2026-12-01T00:00:00.000Z') +
            '\n',
        );
        utimesSync(stalePath, staleTime, staleTime);
      }
      for (let index = 0; index < 3; index++) {
        writeFileSync(
          join(directory, `recent-${index}_20261230_113000.log`),
          'aw phase log-opened run host-recent\n' +
            logLine('2026-12-30T11:30:00.000Z') +
            '\n',
        );
      }

      jest.mocked(fsPromises.stat).mockClear();

      await expect(
        repository(directory).countByHostname(nowMs),
      ).resolves.toEqual(new Map([['host-recent', 3]]));
      expect(fsPromises.stat).not.toHaveBeenCalled();
    });
  }, 60000);

  it('skips a log moved away after directory listing', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      writeFileSync(
        join(directory, 'normal.log'),
        'aw phase log-opened run host\n' +
          logLine('2026-12-30T11:30:00.000Z') +
          '\n',
      );
      symlinkSync(join(directory, 'missing.log'), join(directory, 'moved.log'));

      await expect(
        repository(directory).countByHostname(nowMs),
      ).resolves.toEqual(new Map([['host', 1]]));
    });
  });

  it('uses persisted windowed counts when the state lock times out', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      writeFileSync(
        join(directory, 'worker.log'),
        'aw phase log-opened run host\n' +
          logLine('2026-12-30T11:30:00.000Z') +
          '\n',
      );
      await expect(
        repository(directory).countByHostname(nowMs),
      ).resolves.toEqual(new Map([['host', 1]]));
      writeFileSync(join(directory, 'state.json.lock'), 'locked');

      await expect(
        new FileSystemWorkerToolCallRepository({
          logDirectory: directory,
          stateFilePath: join(directory, 'state.json'),
          lockTimeoutMs: 1,
        }).countByHostname(nowMs),
      ).resolves.toEqual(new Map([['host', 1]]));
    });
  });

  it('reports malformed tool result lines once per file read without counting them', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      const errors: string[] = [];
      writeFileSync(
        join(directory, 'worker.log'),
        'aw phase log-opened run host\n' +
          '{"tool_result":\n' +
          '{"tool_result": invalid}\n',
      );

      await expect(
        repository(directory, (message) =>
          errors.push(message),
        ).countByHostname(nowMs),
      ).resolves.toEqual(new Map());
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('worker.log');
    });
  });

  it('reports a failure to remove temporary state once', async () => {
    await runWithTemporaryDirectory(async (directory) => {
      const errors: string[] = [];
      const originalUnlink =
        jest.requireActual<typeof import('fs/promises')>('fs/promises').unlink;
      jest.mocked(fsPromises.unlink).mockImplementation((filePath) => {
        if (String(filePath).includes('.tmp')) {
          const error = Object.assign(new Error('remove failed'), {
            code: 'EIO',
          });
          return Promise.reject(error);
        }
        return originalUnlink(filePath);
      });

      await expect(
        repository(directory, (message) =>
          errors.push(message),
        ).countByHostname(nowMs),
      ).resolves.toEqual(new Map());
      expect(errors.some((message) => message.includes('remove failed'))).toBe(
        true,
      );
      jest.mocked(fsPromises.unlink).mockImplementation(originalUnlink);
    });
  });
});
