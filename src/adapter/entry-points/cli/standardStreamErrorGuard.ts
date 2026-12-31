import { writeSync } from 'node:fs';

export type StandardStreamErrorGuardOptions = {
  stdout: NodeJS.EventEmitter;
  stderr: NodeJS.EventEmitter;
  exit: (code: number) => void;
  writeStderrLine: (line: string) => void;
  onUnexpectedStreamError: (error: unknown) => void;
};

const isEpipeError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  error.code === 'EPIPE';

export const writeStderrLineSynchronously = (line: string): void => {
  writeSync(2, `${line}\n`);
};

/**
 * A closed reader of the CLI's own standard streams (EPIPE) is an ordinary
 * end of the reader, not a CLI defect: it exits 1 without an error report.
 * Any other error on those streams keeps going to onUnexpectedStreamError.
 */
export const installStandardStreamErrorGuards = (
  options: StandardStreamErrorGuardOptions,
): void => {
  let readerClosedHandled = false;

  const writeReaderClosedLine = (): void => {
    try {
      options.writeStderrLine(
        'github-issue-tower-defence-management: stdout reader closed (EPIPE); exiting 1 without an error report',
      );
    } catch (writeError: unknown) {
      if (!isEpipeError(writeError)) {
        throw writeError;
      }
    }
  };

  const handleReaderClosed = (stream: 'stdout' | 'stderr'): void => {
    if (readerClosedHandled) {
      return;
    }
    readerClosedHandled = true;
    if (stream === 'stdout') {
      writeReaderClosedLine();
    }
    options.exit(1);
  };

  options.stdout.on('error', (error: unknown) => {
    if (isEpipeError(error)) {
      handleReaderClosed('stdout');
      return;
    }
    options.onUnexpectedStreamError(error);
  });
  options.stderr.on('error', (error: unknown) => {
    if (isEpipeError(error)) {
      handleReaderClosed('stderr');
      return;
    }
    options.onUnexpectedStreamError(error);
  });
};
