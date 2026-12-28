import { Issue } from '../entities/Issue';
import { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';
import { findNewestAwLog } from './findNewestAwLog';

const REFUSED_LAUNCH_LAST_LINE_PATTERNS = [
  /^.+; retry after \d+ s; exiting without starting a worker$/,
  /^(?:This host takes no new worker: |CPU load average \(|Available memory \(|GraphQL rate limit low \().+; exiting immediately$/,
  /^Host is swapping or I\/O bound \(.+\); exiting immediately$/,
];

export const isRefusedLaunchAttempt = async (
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
    '1',
    newestLogPath,
  ]);
  if (tail.exitCode !== 0) {
    throw new Error(
      `isRefusedLaunchAttempt: could not read the last line of ${newestLogPath}: ${tail.stderr.trim()}`,
    );
  }
  return REFUSED_LAUNCH_LAST_LINE_PATTERNS.some((pattern) =>
    pattern.test(tail.stdout.trim()),
  );
};
