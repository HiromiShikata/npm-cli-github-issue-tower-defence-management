import { execFileSync, spawn } from 'node:child_process';
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import {
  createStandardStreamAsyncLog,
  isRegularFileDescriptor,
} from './standardStreamAsyncLog';

const FLUSH_TIMEOUT_MS = 10_000;
const LARGE_CHUNK_BYTES = 200_000;
const SHORT_STALL_TIMEOUT_MS = 50;
const HEALTHY_DISK_STALL_TIMEOUT_MS = 5_000;

const runChild = (
  scriptPath: string,
  logPath: string,
  mode: string,
): Promise<{ exitCode: number | null }> => {
  const logFd = openSync(logPath, 'a');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, mode], {
      stdio: ['ignore', logFd, logFd],
    });
    child.on('error', reject);
    child.on('exit', (exitCode) => {
      closeSync(logFd);
      resolve({ exitCode });
    });
  });
};

const childScript = (modulePath: string): string =>
  [
    `const { installStandardStreamAsyncLog } = require(${JSON.stringify(modulePath)});`,
    'installStandardStreamAsyncLog();',
    'for (let index = 0; index < 500; index += 1) {',
    '  console.log(`line ${index}`);',
    '}',
    'console.error("error line");',
    'const mode = process.argv[2];',
    "if (mode === 'exit') process.exit(0);",
    "if (mode === 'uncaught') throw new Error('boom');",
    "if (mode === 'sigterm') {",
    "  process.once('SIGTERM', () => process.exit(0));",
    "  setTimeout(() => process.kill(process.pid, 'SIGTERM'), 0);",
    '}',
  ].join('\n');

const expectedLogLines = (): string[] => [
  ...Array.from({ length: 500 }, (_, index) => `line ${index}`),
  'error line',
];

describe('isRegularFileDescriptor', () => {
  let workDir: string;
  let regularFilePath: string;
  let fifoPath: string;

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), 'standard-stream-async-log-fd-'));
    regularFilePath = join(workDir, 'regular.log');
    fifoPath = join(workDir, 'pipe');
    writeFileSync(regularFilePath, '');
    execFileSync('mkfifo', [fifoPath]);
  });

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it.each([
    { name: 'regular file', path: () => regularFilePath, expected: true },
    { name: 'named pipe', path: () => fifoPath, expected: false },
  ])('returns $expected for a $name', ({ path, expected }) => {
    const fd = openSync(path(), 'r+');
    try {
      expect(isRegularFileDescriptor(fd)).toBe(expected);
    } finally {
      closeSync(fd);
    }
  });

  it('returns false for a closed descriptor', () => {
    const fd = openSync(regularFilePath, 'r');
    closeSync(fd);
    expect(isRegularFileDescriptor(fd)).toBe(false);
  });
});

describe('createStandardStreamAsyncLog', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'standard-stream-async-log-'));
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('writes lines from both descriptors to one file in call order', () => {
    const logPath = join(workDir, 'shared.log');
    const fd = openSync(logPath, 'a');
    const log = createStandardStreamAsyncLog({
      maxPendingBytes: 1024 * 1024,
      stallTimeoutMs: SHORT_STALL_TIMEOUT_MS,
      flushTimeoutMs: FLUSH_TIMEOUT_MS,
    });
    log.write(fd, Buffer.from('out 1\n'));
    log.write(fd, Buffer.from('out 2\n'));
    log.write(fd, Buffer.from('out 3\n'));
    log.flushSync();
    closeSync(fd);
    expect(readFileSync(logPath, 'utf8')).toBe('out 1\nout 2\nout 3\n');
  });

  it('does not block the caller while the file is stalled', () => {
    const fifoPath = join(workDir, 'stalled-pipe');
    execFileSync('mkfifo', [fifoPath]);
    const fifoFd = openSync(fifoPath, 'r+');
    const log = createStandardStreamAsyncLog({
      maxPendingBytes: 1024 * 1024,
      stallTimeoutMs: SHORT_STALL_TIMEOUT_MS,
      flushTimeoutMs: FLUSH_TIMEOUT_MS,
    });
    const startedAt = Date.now();
    log.write(fifoFd, Buffer.alloc(LARGE_CHUNK_BYTES, 'x'));
    log.write(fifoFd, Buffer.from('after stall\n'));
    expect(Date.now() - startedAt).toBeLessThan(1000);
    closeSync(fifoFd);
    log.flushSync();
  });

  it('keeps every line of a synchronous burst that the file accepts', () => {
    const logPath = join(workDir, 'burst.log');
    const fd = openSync(logPath, 'a');
    const log = createStandardStreamAsyncLog({
      maxPendingBytes: 64 * 1024,
      stallTimeoutMs: HEALTHY_DISK_STALL_TIMEOUT_MS,
      flushTimeoutMs: FLUSH_TIMEOUT_MS,
    });
    const lines = Array.from(
      { length: 20_000 },
      (_, index) => `burst ${index}\n`,
    );
    lines.forEach((line) => {
      log.write(fd, Buffer.from(line));
    });
    expect(log.flushSync()).toBe(0);
    closeSync(fd);
    expect(readFileSync(logPath, 'utf8')).toBe(lines.join(''));
  });

  it('drops the oldest queued lines beyond the bound and records how many', () => {
    const fifoPath = join(workDir, 'bounded-pipe');
    const logPath = join(workDir, 'bounded.log');
    execFileSync('mkfifo', [fifoPath]);
    const fifoFd = openSync(fifoPath, 'r+');
    const log = createStandardStreamAsyncLog({
      maxPendingBytes: 10,
      stallTimeoutMs: SHORT_STALL_TIMEOUT_MS,
      flushTimeoutMs: FLUSH_TIMEOUT_MS,
    });
    const big = 'x'.repeat(LARGE_CHUNK_BYTES) + '\n';
    log.write(fifoFd, Buffer.from(big));
    ['L1\n', 'L2\n', 'L3\n', 'L4\n', 'L5\n', 'L6\n'].forEach((line) => {
      log.write(fifoFd, Buffer.from(line));
    });

    const reader = spawn('sh', ['-c', `cat "${fifoPath}" > "${logPath}"`], {
      stdio: 'ignore',
    });
    const readerExited = new Promise<void>((resolve) => {
      reader.on('exit', () => resolve());
    });
    log.flushSync();
    closeSync(fifoFd);

    return readerExited.then(() => {
      expect(readFileSync(logPath, 'utf8')).toBe(
        big +
          'github-issue-tower-defence-management: 3 log lines were dropped while the log file was not writable\n' +
          'L4\nL5\nL6\n',
      );
    });
  });

  it('counts lines the file rejected during the exit flush', () => {
    const readOnlyPath = join(workDir, 'read-only.log');
    writeFileSync(readOnlyPath, '');
    const fd = openSync(readOnlyPath, 'r');
    const log = createStandardStreamAsyncLog({
      maxPendingBytes: 1024,
      stallTimeoutMs: SHORT_STALL_TIMEOUT_MS,
      flushTimeoutMs: FLUSH_TIMEOUT_MS,
    });
    log.write(fd, Buffer.from('lost line\n'));
    log.write(fd, Buffer.from('another line\n'));
    expect(log.flushSync()).toBe(2);
    expect(() => {
      log.write(fd, Buffer.from('after flush\n'));
    }).not.toThrow();
    closeSync(fd);
  });

  it('flushes pending lines synchronously on flushSync', () => {
    const logPath = join(workDir, 'flush.log');
    const fd = openSync(logPath, 'a');
    const log = createStandardStreamAsyncLog({
      maxPendingBytes: 1024 * 1024,
      stallTimeoutMs: SHORT_STALL_TIMEOUT_MS,
      flushTimeoutMs: FLUSH_TIMEOUT_MS,
    });
    const lines = Array.from(
      { length: 200 },
      (_, index) => `pending ${index}\n`,
    );
    lines.forEach((line) => {
      log.write(fd, Buffer.from(line));
    });
    log.flushSync();
    closeSync(fd);
    expect(readFileSync(logPath, 'utf8')).toBe(lines.join(''));
  });
});

describe('installStandardStreamAsyncLog in a child process', () => {
  let workDir: string;
  let modulePath: string;
  let scriptPath: string;

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), 'standard-stream-async-log-child-'));
    const sourcePath = join(__dirname, 'standardStreamAsyncLog.ts');
    const sourceText = readFileSync(sourcePath, 'utf8');
    const transpiled = ts.transpileModule(sourceText, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
      },
    }).outputText;
    modulePath = join(workDir, 'standardStreamAsyncLog.js');
    scriptPath = join(workDir, 'child.js');
    writeFileSync(modulePath, transpiled);
    writeFileSync(scriptPath, childScript(modulePath));
  });

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it.each([
    { name: 'natural exit', mode: 'natural', expectedExitCode: 0 },
    { name: 'process.exit', mode: 'exit', expectedExitCode: 0 },
    { name: 'uncaught exception', mode: 'uncaught', expectedExitCode: 1 },
    {
      name: 'SIGTERM handled by process.exit',
      mode: 'sigterm',
      expectedExitCode: 0,
    },
  ])(
    'flushes every line in order on $name and keeps the exit code',
    async ({ mode, expectedExitCode }) => {
      const logPath = join(workDir, `${mode}.log`);
      writeFileSync(logPath, '');
      const { exitCode } = await runChild(scriptPath, logPath, mode);
      expect(exitCode).toBe(expectedExitCode);
      const content = readFileSync(logPath, 'utf8');
      const written = content
        .split('\n')
        .filter((line) => line === 'error line' || /^line \d+$/.test(line));
      expect(written).toEqual(expectedLogLines());
    },
  );
});

describe('installStandardStreamAsyncLog on a pipe', () => {
  let workDir: string;
  let scriptPath: string;

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), 'standard-stream-async-log-pipe-'));
    const sourceText = readFileSync(
      join(__dirname, 'standardStreamAsyncLog.ts'),
      'utf8',
    );
    const transpiled = ts.transpileModule(sourceText, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
      },
    }).outputText;
    const modulePath = join(workDir, 'standardStreamAsyncLog.js');
    scriptPath = join(workDir, 'pipe-child.js');
    writeFileSync(modulePath, transpiled);
    writeFileSync(
      scriptPath,
      [
        `const { installStandardStreamAsyncLog } = require(${JSON.stringify(modulePath)});`,
        'const originalStdoutWrite = process.stdout.write;',
        'const uninstall = installStandardStreamAsyncLog();',
        'const patched = process.stdout.write !== originalStdoutWrite;',
        'process.stdout.write(`patched=${patched}\\n`);',
        'process.stdout.write("pipe line\\n");',
        'uninstall();',
      ].join('\n'),
    );
  });

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('leaves a pipe unpatched and its output byte-identical', async () => {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [scriptPath], {
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      let collected = '';
      child.stdout.on('data', (chunk: Buffer) => {
        collected += chunk.toString('utf8');
      });
      child.on('error', reject);
      child.on('exit', (code) => {
        if (code === 0) {
          resolve(collected);
          return;
        }
        reject(new Error(`pipe child exited with ${String(code)}`));
      });
    });
    expect(stdout).toBe('patched=false\npipe line\n');
  });
});
