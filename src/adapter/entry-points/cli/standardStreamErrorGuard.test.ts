import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as ts from 'typescript';
import { installStandardStreamErrorGuards } from './standardStreamErrorGuard';

const errorWithCode = (code: string): Error =>
  Object.assign(new Error(`write ${code}`), { code });

describe('installStandardStreamErrorGuards', () => {
  const setup = (): {
    stdout: EventEmitter;
    stderr: EventEmitter;
    exit: jest.Mock;
    writeStderrLine: jest.Mock;
    onUnexpectedStreamError: jest.Mock;
  } => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const exit = jest.fn();
    const writeStderrLine = jest.fn();
    const onUnexpectedStreamError = jest.fn();
    installStandardStreamErrorGuards({
      stdout,
      stderr,
      exit,
      writeStderrLine,
      onUnexpectedStreamError,
    });
    return {
      stdout,
      stderr,
      exit,
      writeStderrLine,
      onUnexpectedStreamError,
    };
  };

  it('exits 1 with one stderr line and no report when stdout EPIPE occurs', () => {
    const { stdout, exit, writeStderrLine, onUnexpectedStreamError } = setup();

    stdout.emit('error', errorWithCode('EPIPE'));

    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
    expect(writeStderrLine).toHaveBeenCalledTimes(1);
    expect(writeStderrLine).toHaveBeenCalledWith(
      expect.stringContaining('EPIPE'),
    );
    expect(onUnexpectedStreamError).not.toHaveBeenCalled();
  });

  it('exits 1 without writing stderr or reporting when stderr EPIPE occurs', () => {
    const { stderr, exit, writeStderrLine, onUnexpectedStreamError } = setup();

    stderr.emit('error', errorWithCode('EPIPE'));

    expect(exit).toHaveBeenCalledWith(1);
    expect(writeStderrLine).not.toHaveBeenCalled();
    expect(onUnexpectedStreamError).not.toHaveBeenCalled();
  });

  it('exits once when stdout EPIPE is followed by stderr EPIPE', () => {
    const { stdout, stderr, exit, onUnexpectedStreamError } = setup();

    stdout.emit('error', errorWithCode('EPIPE'));
    stderr.emit('error', errorWithCode('EPIPE'));

    expect(exit).toHaveBeenCalledTimes(1);
    expect(onUnexpectedStreamError).not.toHaveBeenCalled();
  });

  it('keeps the existing reporting path for a non-EPIPE stdout error', () => {
    const { stdout, exit, onUnexpectedStreamError } = setup();
    const error = errorWithCode('EIO');

    stdout.emit('error', error);

    expect(onUnexpectedStreamError).toHaveBeenCalledWith(error);
    expect(exit).not.toHaveBeenCalled();
  });

  it('keeps the existing reporting path for a non-EPIPE stderr error', () => {
    const { stderr, exit, onUnexpectedStreamError } = setup();
    const error = errorWithCode('EIO');

    stderr.emit('error', error);

    expect(onUnexpectedStreamError).toHaveBeenCalledWith(error);
    expect(exit).not.toHaveBeenCalled();
  });

  it('still writes the stderr line when that write itself fails', () => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const exit = jest.fn();
    installStandardStreamErrorGuards({
      stdout,
      stderr,
      exit,
      writeStderrLine: () => {
        throw errorWithCode('EPIPE');
      },
      onUnexpectedStreamError: jest.fn(),
    });

    expect(() => stdout.emit('error', errorWithCode('EPIPE'))).not.toThrow();
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('rethrows a non-EPIPE error from the stderr line write without exiting', () => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const exit = jest.fn();
    const writeError = errorWithCode('EIO');
    installStandardStreamErrorGuards({
      stdout,
      stderr,
      exit,
      writeStderrLine: () => {
        throw writeError;
      },
      onUnexpectedStreamError: jest.fn(),
    });

    expect(() => stdout.emit('error', errorWithCode('EPIPE'))).toThrow(
      writeError,
    );
    expect(exit).not.toHaveBeenCalled();
  });
});

describe('stdout reader closed in a real child process', () => {
  const guardSourcePath = path.join(__dirname, 'standardStreamErrorGuard.ts');
  let workDir: string;

  beforeAll(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stdout-reader-closed-'));
    const transpiled = ts.transpileModule(
      fs.readFileSync(guardSourcePath, 'utf8'),
      {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2020,
        },
      },
    ).outputText;
    fs.writeFileSync(path.join(workDir, 'guard.js'), transpiled);
    fs.writeFileSync(
      path.join(workDir, 'child.js'),
      [
        "const fs = require('node:fs');",
        "const { installStandardStreamErrorGuards } = require('./guard.js');",
        'const marker = process.argv[2];',
        'const mode = process.argv[3];',
        'installStandardStreamErrorGuards({',
        '  stdout: process.stdout,',
        '  stderr: process.stderr,',
        '  exit: (code) => process.exit(code),',
        '  writeStderrLine: (line) => fs.writeSync(2, line + "\\n"),',
        '  onUnexpectedStreamError: () => fs.appendFileSync(marker, "REPORTED\\n"),',
        '});',
        "process.stderr.write('ready\\n');",
        "if (mode === 'non-epipe') {",
        "  process.stdout.emit('error', Object.assign(new Error('boom'), { code: 'EIO' }));",
        '} else {',
        "  setInterval(() => process.stdout.write('x'.repeat(65536)), 1);",
        '}',
      ].join('\n'),
    );
  });

  afterAll(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  const runChild = (
    mode: string,
    closeStderrToo: boolean,
  ): Promise<{ code: number | null; stderr: string; reported: boolean }> => {
    const marker = path.join(workDir, `marker-${mode}-${closeStderrToo}`);
    return new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [path.join(workDir, 'child.js'), marker, mode],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let stderr = '';
      let closedReader = false;
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
        if (!closedReader && stderr.includes('ready\n')) {
          closedReader = true;
          child.stdout.destroy();
          if (closeStderrToo) {
            child.stderr.destroy();
          }
        }
      });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('child did not exit'));
      }, 20_000);
      child.on('error', reject);
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({
          code,
          stderr,
          reported: fs.existsSync(marker),
        });
      });
    });
  };

  it('exits non-zero with one EPIPE line on stderr and no report', async () => {
    const result = await runChild('epipe', false);

    expect(result.code).not.toBe(0);
    expect(result.reported).toBe(false);
    const causeLines = result.stderr
      .split('\n')
      .filter((line) => line.includes('EPIPE'));
    expect(causeLines).toHaveLength(1);
  }, 30_000);

  it('exits non-zero and does not report when stderr is also gone', async () => {
    const result = await runChild('epipe', true);

    expect(result.code).toBe(1);
    expect(result.reported).toBe(false);
  }, 30_000);

  it('still reports a non-EPIPE stdout error', async () => {
    const result = await runChild('non-epipe', false);

    expect(result.reported).toBe(true);
  }, 30_000);
});
