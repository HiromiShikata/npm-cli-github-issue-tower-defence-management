import { Issue } from '../entities/Issue';
import { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';
import { findNewestAwLog } from './findNewestAwLog';

const SIGNAL_EXIT_CODES = new Set(['129', '130', '137', '143']);
const COMMAND_FINISHED_LINE_PATTERN =
  /^(?:Claude|Codex) command finished with exit code: (\d+)$/;
const WORKER_SCOPE_FINISHED_LINE_PATTERN =
  /^Worker scope .+ ended with exit code (\d+)$/;
const AW_LOG_START_STAMP_PATTERN =
  /_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})(?:\.log)?$/;

export const launchStartedAtOfAwLogPath = (logPath: string): Date | null => {
  const match = AW_LOG_START_STAMP_PATTERN.exec(logPath);
  if (match === null) return null;
  const [year, month, day, hour, minute, second] = match
    .slice(1)
    .map((part) => Number(part));
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second));
};

export const isSignalTerminatedSessionLog = (
  lines: readonly string[],
): boolean => {
  const commandLines = lines.filter((line) =>
    COMMAND_FINISHED_LINE_PATTERN.test(line),
  );
  if (commandLines.length > 0) {
    const match = COMMAND_FINISHED_LINE_PATTERN.exec(commandLines.at(-1) ?? '');
    return match !== null && SIGNAL_EXIT_CODES.has(match[1]);
  }

  return lines.slice(-20).some((line) => {
    const match = WORKER_SCOPE_FINISHED_LINE_PATTERN.exec(line);
    return match !== null && SIGNAL_EXIT_CODES.has(match[1]);
  });
};

export type SignalTerminationCheck = {
  signalTerminated: boolean;
  // Start of the newest aw log's launch, read from the log file name; null when the name has no start stamp.
  launchStartedAt: Date | null;
};

export const checkSignalTerminatedSession = async (
  issue: Pick<Issue, 'org' | 'repo' | 'number'>,
  localCommandRunner: LocalCommandRunner,
  awLogDirectoryPath: string | null,
): Promise<SignalTerminationCheck> => {
  const newestLogPath = await findNewestAwLog(
    issue,
    localCommandRunner,
    awLogDirectoryPath,
  );
  if (newestLogPath === null) {
    return { signalTerminated: false, launchStartedAt: null };
  }
  const launchStartedAt = launchStartedAtOfAwLogPath(newestLogPath);
  const commandFinishedLines = await localCommandRunner.runCommand('grep', [
    '-E',
    '^(Claude|Codex) command finished with exit code: [0-9]+$',
    newestLogPath,
  ]);
  if (
    commandFinishedLines.exitCode !== 0 &&
    commandFinishedLines.exitCode !== 1
  ) {
    throw new Error(
      `isSignalTerminatedSession: could not read ${newestLogPath}: ${commandFinishedLines.stderr.trim()}`,
    );
  }
  if (commandFinishedLines.exitCode === 0) {
    return {
      signalTerminated: isSignalTerminatedSessionLog(
        commandFinishedLines.stdout
          .split(/\r?\n/)
          .filter((line) => line !== ''),
      ),
      launchStartedAt,
    };
  }
  const tail = await localCommandRunner.runCommand('tail', [
    '-n',
    '20',
    newestLogPath,
  ]);
  if (tail.exitCode !== 0) {
    throw new Error(
      `isSignalTerminatedSession: could not read ${newestLogPath}: ${tail.stderr.trim()}`,
    );
  }
  return {
    signalTerminated: isSignalTerminatedSessionLog(tail.stdout.split(/\r?\n/)),
    launchStartedAt,
  };
};

export const isSignalTerminatedSession = async (
  issue: Pick<Issue, 'org' | 'repo' | 'number'>,
  localCommandRunner: LocalCommandRunner,
  awLogDirectoryPath: string | null,
): Promise<boolean> =>
  (
    await checkSignalTerminatedSession(
      issue,
      localCommandRunner,
      awLogDirectoryPath,
    )
  ).signalTerminated;
