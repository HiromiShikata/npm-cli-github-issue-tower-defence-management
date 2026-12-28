import { Issue } from '../entities/Issue';
import { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';
import { findNewestAwLog } from './findNewestAwLog';

const SIGNAL_EXIT_CODES = new Set(['129', '130', '137', '143']);
const SIGNAL_TERMINATED_LINE_PATTERN =
  /^(?:Worker scope .+ ended with exit code|Claude command finished with exit code:|Codex command finished with exit code:) (\d+)$/;

export const isSignalTerminatedSessionLine = (line: string): boolean => {
  const match = SIGNAL_TERMINATED_LINE_PATTERN.exec(line);
  return match !== null && SIGNAL_EXIT_CODES.has(match[1]);
};

export const isSignalTerminatedSession = async (
  issue: Pick<Issue, 'org' | 'repo' | 'number'>,
  localCommandRunner: LocalCommandRunner,
  awLogDirectoryPath: string | null,
): Promise<boolean> => {
  const newestLogPath = await findNewestAwLog(
    issue,
    localCommandRunner,
    awLogDirectoryPath,
  );
  if (newestLogPath === null) return false;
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
  return tail.stdout.split(/\r?\n/).some(isSignalTerminatedSessionLine);
};
